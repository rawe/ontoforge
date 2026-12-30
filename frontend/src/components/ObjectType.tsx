import type { RuntimeSchema } from '@/api/types'
import { TypeChip } from '@/components/TypeChip'

/** The type of a changed object: an entity type's chip, a relation type's name. */
export function ObjectType({ schema, typeKey }: { schema: RuntimeSchema | undefined; typeKey: string }) {
  const entityType = schema?.entityTypes.find((t) => t.key === typeKey)
  if (entityType !== undefined) {
    return <TypeChip typeKey={entityType.key} displayName={entityType.displayName} size="sm" />
  }
  const relationType = schema?.relationTypes.find((t) => t.key === typeKey)
  return <span className="text-[12.5px] text-muted-foreground">{relationType?.displayName ?? typeKey}</span>
}
