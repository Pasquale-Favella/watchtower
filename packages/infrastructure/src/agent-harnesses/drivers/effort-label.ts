/** Only for agents that name a level by its id; any id gets a readable label. */
export const effortLabel = (id: string): string =>
  id === 'xhigh' ? 'Extra high' : `${id.charAt(0).toUpperCase()}${id.slice(1)}`
