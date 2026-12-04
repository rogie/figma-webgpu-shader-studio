export const colors = ['#4234a0', '#aa385e', '#16755d'] as const

export function composition(color: (typeof colors)[number], strength: number) {
  const fill = { id: 'fill', type: 'color', color, shaderId: null, values: {}, enabled: true }
  return {
    fills: [fill],
    fill,
    effects: [{ id: 'grain', shaderId: 'draft:pilot-grain', values: { strength }, enabled: true }],
    inputs: [],
  }
}

type Graph = ReturnType<typeof composition>
export type PilotState = { graph: Graph; checkpoints: { revision: number; graph: Graph }[]; shared: Graph | null; mediaFilename: string }
export type PilotView = { id: string; revision: number; state: PilotState }

export function starterState(mediaFilename: string): PilotState {
  const graph = composition(colors[0], 25)
  return { graph, checkpoints: [{ revision: 1, graph }], shared: null, mediaFilename }
}
