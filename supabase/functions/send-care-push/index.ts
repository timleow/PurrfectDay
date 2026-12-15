import { createClient } from "npm:@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const authorization = request.headers.get("Authorization");
  if (!authorization) return json({ error: "Unauthorized" }, 401);
  const url = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const vapidPublicKey = Deno.env.get("VAPID_PUBLIC_KEY");
  const vapidPrivateKey = Deno.env.get("VAPID_PRIVATE_KEY");
  const vapidSubject = Deno.env.get("VAPID_SUBJECT") ?? "mailto:support@purrfectday.app";
  if (!url || !serviceKey || !anonKey || !vapidPublicKey || !vapidPrivateKey) return json({ error: "Push delivery is not configured." }, 503);

  const authClient = createClient(url, anonKey, { global: { headers: { Authorization: authorization } }, auth: { persistSession: false } });
  const { data: authData, error: authError } = await authClient.auth.getUser();
  if (authError || !authData.user) return json({ error: "Unauthorized" }, 401);

  let eventIds: unknown;
  try { ({ eventIds } = await request.json()); } catch { return json({ error: "Invalid request body" }, 400); }
  if (!Array.isArray(eventIds) || eventIds.length === 0 || eventIds.length > 100 || eventIds.some((id) => typeof id !== "string")) return json({ error: "Invalid event ids" }, 400);

  const admin = createClient(url, serviceKey, { auth: { persistSession: false } });
  const response = json({ queued: true });
  // Keep the UI request fast, but wait past the full undo window before sending.
  // The delivery task reloads events and reversals after the wait, so an event
  // undone while the user can still undo it never becomes a phone notification.
  EdgeRuntime.waitUntil(deliverNotifications({
    admin,
    eventIds,
    actorUserId: authData.user.id,
    vapidPublicKey,
    vapidPrivateKey,
    vapidSubject,
  }).catch((error) => console.error("Care push delivery failed:", error)));
  return response;
});

async function deliverNotifications({
  admin,
  eventIds,
  actorUserId,
  vapidPublicKey,
  vapidPrivateKey,
  vapidSubject,
}: {
  admin: ReturnType<typeof createClient>;
  eventIds: string[];
  actorUserId: string;
  vapidPublicKey: string;
  vapidPrivateKey: string;
  vapidSubject: string;
}) {
  // App-level undo remains available for up to 15 seconds. Leave a small
  // margin for the undo request to reach the database before checking reversals.
  await new Promise((resolve) => setTimeout(resolve, 16_000));
  const { data: events, error: eventsError } = await admin.from("care_events")
    .select("id,family_id,cat_id,actor_user_id,metric,amount_delta,unit,detail,occurred_at,action_name_snapshot,action_icon_snapshot,action_unit_snapshot,reverses_event_id")
    .in("id", eventIds)
    .eq("actor_user_id", actorUserId);
  if (eventsError) throw new Error("Could not load care events for push delivery.");
  const allowedEvents = events ?? [];
  if (!allowedEvents.length) return;

  const familyIds = [...new Set(allowedEvents.map((event) => event.family_id))];
  const catIds = [...new Set(allowedEvents.map((event) => event.cat_id))];
  const [membersResult, catsResult, reversalsResult] = await Promise.all([
    admin.from("family_members").select("family_id,user_id,display_name,email").in("family_id", familyIds).not("user_id", "is", null),
    admin.from("cats").select("id,name").in("id", catIds),
    admin.from("care_events").select("reverses_event_id").in("reverses_event_id", allowedEvents.map((event) => event.id)),
  ]);
  if (membersResult.error || catsResult.error || reversalsResult.error) throw new Error("Could not load family notification recipients.");
  const reversedIds = new Set((reversalsResult.data ?? []).map((event) => event.reverses_event_id));
  const activeEvents = allowedEvents.filter((event) => Number(event.amount_delta) > 0 && !event.reverses_event_id && !reversedIds.has(event.id));
  if (!activeEvents.length) return;
  const recipients = (membersResult.data ?? []).filter((member) => member.user_id !== actorUserId && activeEvents.some((event) => event.family_id === member.family_id));
  const recipientIds = [...new Set(recipients.map((member) => member.user_id).filter(Boolean))] as string[];
  if (!recipientIds.length) return;

  const { data: subscriptions, error: subscriptionsError } = await admin.from("push_subscriptions")
    .select("id,user_id,subscription").in("user_id", recipientIds);
  if (subscriptionsError) throw new Error("Could not load device subscriptions.");
  const catNames = new Map((catsResult.data ?? []).map((cat) => [cat.id, cat.name]));
  const memberNames = new Map((membersResult.data ?? []).map((member) => [member.user_id, member.display_name || member.email.split("@")[0]]));
  webpush.setVapidDetails(vapidSubject, vapidPublicKey, vapidPrivateKey);

  let sent = 0;
  const expiredSubscriptionIds: string[] = [];
  for (const subscriptionRow of subscriptions ?? []) {
    const familyId = recipients.find((member) => member.user_id === subscriptionRow.user_id)?.family_id;
    const familyEvents = activeEvents.filter((event) => event.family_id === familyId);
    const event = familyEvents[0];
    if (!event) continue;
    const actor = memberNames.get(event.actor_user_id) ?? "A family member";
    const catNamesForEvents = [...new Set(familyEvents.map((item) => catNames.get(item.cat_id) ?? "your cat"))];
    const cat = catNamesForEvents.join(", ");
    const body = familyEvents.length === 1
      ? `${actor} · ${event.action_name_snapshot ?? event.metric}: ${event.detail}`
      : `${actor} logged ${familyEvents.length} care updates for ${cat}.`;
    const payload = JSON.stringify({
      title: `${cat} care update${familyEvents.length > 1 ? "s" : ""}`,
      body,
      url: `/?tab=care&cat=${encodeURIComponent(event.cat_id)}`,
      tag: `care-${event.id}`,
    });
    try {
      await webpush.sendNotification(subscriptionRow.subscription, payload);
      sent += 1;
    } catch (error) {
      const status = (error as { statusCode?: number }).statusCode;
      if (status === 404 || status === 410) expiredSubscriptionIds.push(subscriptionRow.id);
    }
  }
  if (expiredSubscriptionIds.length) await admin.from("push_subscriptions").delete().in("id", expiredSubscriptionIds);
  console.info(`Sent ${sent} care push notification(s).`);
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
}
