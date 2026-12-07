/**
 * Whether a course can be enrolled in / bought right now. Pure and dependency-free so checkout, the course card, the
 * course page, the admin screen and the tests all apply exactly the same rule.
 *
 * Free courses are always open. A PAID course is "Coming soon" unless it has been opened:
 *  - the course record's `salesOpen` (set from the admin screen, no redeploy) always wins;
 *  - with nothing recorded, only the ids listed here are open. A newly added paid course therefore cannot be sold
 *    by accident.
 */
export const DEFAULT_OPEN_PAID_COURSES: readonly string[] = ['ai-strategy-intensive'];

export function isOpenForEnrolment(course: { id?: string; isFree?: boolean; salesOpen?: unknown }): boolean {
  if (course.isFree) return true;
  if (typeof course.salesOpen === 'boolean') return course.salesOpen;
  return DEFAULT_OPEN_PAID_COURSES.includes(course.id ?? '');
}
