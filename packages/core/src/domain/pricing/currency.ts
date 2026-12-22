export function formatCost(costUSD: number): string {
  if (costUSD >= 1) return `$${costUSD.toFixed(2)}`
  if (costUSD >= 0.01) return `$${costUSD.toFixed(3)}`
  if (costUSD >= 0.0001) return `$${costUSD.toFixed(4)}`
  return `$${costUSD.toFixed(2)}`
}
