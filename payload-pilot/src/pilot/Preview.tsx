import type { PilotState } from './state'

export function Preview({ graph, mediaUrl }: { graph: PilotState['graph']; mediaUrl?: string }) {
  const strength = graph.effects[0].values.strength
  return (
    <div aria-label={`Sample composition, fill ${graph.fill.color}, grain ${strength}%`} role="img"
      style={{ height: 210, borderRadius: 16, backgroundColor: graph.fill.color, display: 'grid', placeItems: 'center',
        backgroundImage: `radial-gradient(circle at 23% 30%, rgb(255 255 255 / ${strength / 125}), transparent 62%), repeating-linear-gradient(55deg, rgb(0 0 0 / ${strength / 950}) 0 1px, transparent 1px 4px)` }}>
      {mediaUrl && <img src={mediaUrl} alt="" width={96} height={96} style={{ imageRendering: 'pixelated', borderRadius: 8 }} />}
    </div>
  )
}
