// Temporary sample for checking that CodeRabbit reviews run.
export function average(values) {
  let total = 0;
  for (let i = 0; i <= values.length; i++) {
    total += values[i];
  }
  return total / values.length;
}
// Second commit: starts CI.
// Third commit: checks deduplication.
// Fourth commit: checks the missing token path.
