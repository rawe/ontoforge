import { memo } from 'react'
import { BaseEdge, EdgeLabelRenderer, type EdgeProps } from '@xyflow/react'
import { PARENT_COLOR } from '@/components/studio/graph/RelationTypeEdge'
import { cn } from '@/lib/utils'
import type { RelationFlowEdge } from './workingSet'

/**
 * Relation edge: subtle stroke + arrowhead (markerEnd set on the edge object)
 * and a small mono relation-type label; a parent relation violet; at a
 * highlighted node, primary and thicker. The canvas routes it between the
 * cards' facing sides (`edgeRouting.ts`); an edge without a route is not drawn.
 */
function RelationEdgeInner({ id, data, markerEnd }: EdgeProps<RelationFlowEdge>) {
  const route = data?.route
  if (route === undefined) return null

  return (
    <>
      <BaseEdge
        id={id}
        path={route.path}
        markerEnd={markerEnd}
        style={data?.emphasised === true
          ? { stroke: 'var(--primary)', strokeWidth: 2.5 }
          : data?.parent === true
            ? { stroke: PARENT_COLOR, strokeWidth: 2 }
            : { stroke: 'var(--border)', strokeWidth: 1.5 }}
      />
      <EdgeLabelRenderer>
        <div
          className={cn(
            'pointer-events-none absolute rounded bg-background/85 px-1 font-mono text-[9.5px] leading-4',
            data?.parent === true ? 'text-(--tc-violet)' : 'text-muted-foreground',
          )}
          style={{ transform: `translate(-50%, -50%) translate(${route.label.x}px, ${route.label.y}px)` }}
        >
          {data?.relation._relationTypeKey}
        </div>
      </EdgeLabelRenderer>
    </>
  )
}

export const RelationEdge = memo(RelationEdgeInner)
