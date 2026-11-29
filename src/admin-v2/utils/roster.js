/** "Class-10 · Roll 1001", leaving out whatever is not set yet. */
export function rosterLabel(person, fallback = '') {
  const parts = [];
  if (person?.class_name) parts.push(person.class_name);
  if (person?.roll_no) parts.push(`Roll ${person.roll_no}`);
  return parts.join(' · ') || fallback;
}
