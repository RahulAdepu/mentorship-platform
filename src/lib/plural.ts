/** "1 row", "2 rows", "0 rows". Pass `many` for irregular plurals ("1 person", "3 people"). */
export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}
