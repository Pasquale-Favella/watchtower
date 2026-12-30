import { createContext } from 'react'

export type MascotCharacter = 'watchtower' | 'director'

/** Who the mascots below are, so the shared timeline shows the agent whose chat it is. */
export const MascotCharacterContext = createContext<MascotCharacter>('watchtower')
