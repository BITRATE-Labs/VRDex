// The first people view is immediate. Later subscriptions must exercise the pending state.
export function recordOperationAdmission(operationIds: readonly string[]) {
  const data = document.documentElement.dataset;
  const admissions = JSON.parse(data.operationAdmissions ?? "[]") as (readonly string[])[];
  admissions.push(operationIds);
  data.operationAdmissions = JSON.stringify(admissions);
  return admissions.length > 1;
}
