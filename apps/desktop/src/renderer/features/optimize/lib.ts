import type { HealthGrade, Impact, OptimizeFinding, WasteAction } from '@watchtower/shared/schemas/optimize'

export function impactDot(impact: Impact): string {
  switch (impact) {
    case 'high':
      return 'bg-destructive'
    case 'medium':
      return 'bg-warning'
    case 'low':
      return 'bg-muted-foreground'
  }
}

export function healthClass(grade: HealthGrade): string {
  switch (grade) {
    case 'A':
      return 'text-success'
    case 'B':
      return 'text-success'
    case 'C':
      return 'text-warning'
    case 'D':
      return 'text-warning'
    case 'F':
      return 'text-destructive'
  }
}

export function healthBar(grade: HealthGrade): string {
  switch (grade) {
    case 'A':
    case 'B':
      return 'bg-success'
    case 'C':
    case 'D':
      return 'bg-warning'
    case 'F':
      return 'bg-destructive'
  }
}

export function trendLabel(trend: 'active' | 'improving' | null): string {
  if (trend === 'improving') return 'improving'
  if (trend === 'active') return 'active'
  return 'no signal'
}

export function fixText(fix: WasteAction): string {
  return fix.type === 'file-content' ? fix.content : fix.text
}

export function findingPrompt(finding: OptimizeFinding): string {
  return [finding.title, finding.explanation, fixText(finding.fix)].join('\n\n')
}
