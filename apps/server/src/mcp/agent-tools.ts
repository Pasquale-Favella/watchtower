import * as Schema from 'effect/Schema'

export const toolInputSchema = (schema: Schema.Top) => ({
  ...Schema.toStandardJSONSchemaV1(schema)['~standard'].jsonSchema.input({ target: 'draft-2020-12' }),
  type: 'object' as const,
})

export const toolResult = (value: unknown) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(value) }],
  structuredContent: value as Record<string, unknown>,
})

export const toolErrorResult = (error: { readonly code: string; readonly message: string }) => ({
  isError: true as const,
  content: [{ type: 'text' as const, text: JSON.stringify(error) }],
})
