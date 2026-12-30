import type { Machine, MachineProblem } from '@watchtower/shared/schemas/machines'

interface ProblemText {
  readonly title: string
  readonly fix: string
  /** Run on the other machine, or here when it checks the way there. */
  readonly command?: (host: string) => string
}

const PROBLEMS: Readonly<Record<MachineProblem, ProblemText>> = {
  unreachable: {
    title: 'Not reachable over SSH',
    fix: 'Check that the machine is on, then that this command signs in without asking anything:',
    command: host => `ssh ${host}`,
  },
  'not-installed': {
    title: 'Watchtower is not set up there',
    fix: 'On that machine, in the Watchtower folder, run:',
    command: () => 'pnpm cli service install',
  },
  'not-running': {
    title: 'Watchtower is not running there',
    fix: 'On that machine, in the Watchtower folder, start it again with:',
    command: () => 'pnpm cli service install',
  },
  'different-version': {
    title: 'A different version of Watchtower',
    fix: 'Update Watchtower on both machines to the same version.',
  },
  lost: { title: 'Connection lost', fix: 'Watchtower keeps trying to connect again.' },
}

export const problemText = (problem: MachineProblem): ProblemText => PROBLEMS[problem]

export function machineStatusLabel(machine: Machine): string {
  switch (machine.state._tag) {
    case 'Connecting':
      return 'Connecting…'
    case 'Connected':
      return 'Connected'
    case 'Unavailable':
      return problemText(machine.state.problem).title
  }
}

export const waitingChats = (machine: Machine): number =>
  machine.state._tag === 'Connected' ? machine.state.chats.filter(chat => chat.needsYou).length : 0
