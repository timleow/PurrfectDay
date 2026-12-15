export default function HolidaySnow() {
  return <div aria-hidden="true" className="holiday-snow">{Array.from({ length: 12 }, (_, index) => <i key={index}>✳</i>)}</div>;
}
