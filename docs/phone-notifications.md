# Phone notifications

Care notifications use Web Push, so they can arrive when PurrfectDay is in the background. A person has to enable notifications on each browser/device. iOS requires the site to be installed on the Home Screen before Safari offers web push.

## Configure Web Push

1. Generate a VAPID key pair with the `web-push` CLI (`web-push generate-vapid-keys --json`). Keep the private key secret.
2. Add the public key as `VITE_WEB_PUSH_PUBLIC_KEY` in local `.env.local` and the Netlify environment settings. Rebuild/redeploy after changing it.
3. Add the private key and public key to Supabase Edge Function secrets. Set `VAPID_SUBJECT` to a contact URI such as `mailto:you@example.com`:

   ```sh
   supabase secrets set VAPID_PUBLIC_KEY="..." VAPID_PRIVATE_KEY="..." VAPID_SUBJECT="mailto:you@example.com"
   ```

4. The migration `20261215151528_cat_specific_care_actions.sql` has been applied to the Supabase project. It adds per-cat action configuration and the RLS-protected device subscription table, and fills missing action display snapshots on older care events.
5. The `send-care-push` Edge Function has been deployed to the Supabase project with JWT verification enabled.
6. Sign in on a phone, open the in-app notification bell, and choose **Enable phone notifications**. The user must grant the browser permission.

The client invokes the function only after care events are confirmed in the database. The function verifies the caller and event ownership, then sends to other signed-in family members’ subscriptions. Push delivery is best effort; the durable local event outbox retries event writes after the app resumes.

## Database rollout

The migration is applied to production. It copied existing family care-action definitions to current cats, kept the old family column for compatibility during rollout, backfilled missing event snapshots, and created the device subscription table. The local migration filename matches the version recorded by Supabase.
