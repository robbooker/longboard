export function chatLoginStageFlag(params: URLSearchParams): boolean {
  const values = params.getAll("stage");
  return values.length === 1 && values[0] === "1";
}
