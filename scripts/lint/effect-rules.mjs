const runMethods = /^(runSync|runPromise|runFork|runCallback)/

export function importedEffectBindings(program) {
  const namespaces = new Set()
  const effectBarrels = new Set()
  const methods = new Map()

  for (const declaration of program.body) {
    if (declaration.type !== 'ImportDeclaration' || typeof declaration.source.value !== 'string') continue
    const source = declaration.source.value
    if (source !== 'effect' && source !== 'effect/Effect') continue

    for (const specifier of declaration.specifiers) {
      if (specifier.type === 'ImportNamespaceSpecifier') {
        if (source === 'effect/Effect') namespaces.add(specifier.local.name)
        else effectBarrels.add(specifier.local.name)
      } else if (specifier.type === 'ImportSpecifier') {
        const imported = specifier.imported.name ?? specifier.imported.value
        if (source === 'effect' && imported === 'Effect') namespaces.add(specifier.local.name)
        else if (source === 'effect/Effect') methods.set(specifier.local.name, imported)
      } else if (specifier.type === 'ImportDefaultSpecifier' && source === 'effect/Effect') {
        namespaces.add(specifier.local.name)
      }
    }
  }

  return { namespaces, effectBarrels, methods }
}

function isEffectNamespace(node, bindings) {
  if (node.type === 'Identifier') return bindings.namespaces.has(node.name)
  return (
    node.type === 'MemberExpression' &&
    !node.computed &&
    node.property.type === 'Identifier' &&
    node.property.name === 'Effect' &&
    node.object.type === 'Identifier' &&
    bindings.effectBarrels.has(node.object.name)
  )
}

function calledEffectMethod(node, bindings) {
  if (node.type !== 'CallExpression') return undefined
  if (node.callee.type === 'Identifier') return bindings.methods.get(node.callee.name)
  if (
    node.callee.type === 'MemberExpression' &&
    !node.callee.computed &&
    node.callee.property.type === 'Identifier' &&
    isEffectNamespace(node.callee.object, bindings)
  ) {
    return node.callee.property.name
  }
  return undefined
}

function isEffectCall(node, method, bindings) {
  return calledEffectMethod(node, bindings) === method
}

export function isRunCall(node, bindings) {
  const method = calledEffectMethod(node, bindings)
  return typeof method === 'string' && runMethods.test(method)
}

const noBareThrowInEffectSync = {
  meta: {
    type: 'problem',
    docs: { description: 'Flag throws executed as Effect defects inside Effect.sync callbacks' },
    schema: [],
    messages: {
      defect:
        'This throw runs inside Effect.sync and becomes a defect. Use Effect.try for a synchronous throw that should become a typed failure; throws adapted by Effect.try/tryPromise are allowed.',
    },
  },
  create(context) {
    const bindings = importedEffectBindings(context.sourceCode.ast)
    return {
      ThrowStatement(node) {
        let current = node.parent
        while (current) {
          if (
            current.type === 'TryStatement' &&
            current.handler &&
            node.range[0] >= current.block.range[0] &&
            node.range[1] <= current.block.range[1]
          )
            break
          if (current.type === 'CallExpression' && isEffectCall(current, 'try', bindings)) break
          if (current.type === 'CallExpression' && isEffectCall(current, 'tryPromise', bindings)) break
          if (current.type === 'CallExpression' && isEffectCall(current, 'sync', bindings)) {
            const callback = current.arguments[0]
            let nearestFunction = node.parent
            while (
              nearestFunction &&
              !['ArrowFunctionExpression', 'FunctionExpression', 'FunctionDeclaration'].includes(nearestFunction.type)
            ) {
              nearestFunction = nearestFunction.parent
            }
            if (
              callback &&
              node.range[0] >= callback.range[0] &&
              node.range[1] <= callback.range[1] &&
              (!nearestFunction || nearestFunction === callback)
            ) {
              context.report({ node, messageId: 'defect' })
            }
            break
          }
          current = current.parent
        }
      },
    }
  },
}

const noRunOutsideCompositionRoot = {
  meta: {
    type: 'problem',
    docs: { description: 'Keep Effect execution at declared composition roots' },
    schema: [{ type: 'array', items: { type: 'string' } }],
    messages: {
      boundary:
        'Static `Effect.run*` calls belong at a process composition root (ADR 0032). Return the Effect and let its owner execute it.',
    },
  },
  create(context) {
    const filename = context.filename.replaceAll('\\', '/')
    const allowed = new Set(context.options[0] ?? [])
    const root = filename.split('/').slice(-4).join('/')
    // Entries are workspace paths (apps/desktop/src/..., packages/<name>/src/...), relative to the config's cwd.
    const cwd = context.cwd.replaceAll('\\', '/').replace(/\/+$/, '')
    const relative = (filename.startsWith(cwd + '/') ? filename.slice(cwd.length + 1) : filename).replace(/^\/+/, '')
    const isAllowed = allowed.has(relative) || [...allowed].some(entry => relative.endsWith(entry)) || allowed.has(root)
    if (isAllowed) return {}

    const bindings = importedEffectBindings(context.sourceCode.ast)
    return {
      CallExpression(node) {
        if (isRunCall(node, bindings)) context.report({ node, messageId: 'boundary' })
      },
    }
  },
}

// ── React effect placement (react skill, lint.md section 4.7) ──
// Effects get a name and a home: components (.tsx) call named use-*.ts hooks,
// and those hooks do not start async work inside an effect callback.
const effectHookNames = new Set(['useEffect', 'useLayoutEffect', 'useInsertionEffect'])
const functionTypes = new Set(['ArrowFunctionExpression', 'FunctionExpression', 'FunctionDeclaration'])

function importedReactBindings(program) {
  const hooks = new Set(effectHookNames)
  const namespaces = new Set(['React'])
  for (const declaration of program.body) {
    if (declaration.type !== 'ImportDeclaration' || declaration.source.value !== 'react') continue
    for (const specifier of declaration.specifiers) {
      if (specifier.type === 'ImportSpecifier') {
        const imported = specifier.imported.name ?? specifier.imported.value
        if (effectHookNames.has(imported)) hooks.add(specifier.local.name)
      } else {
        namespaces.add(specifier.local.name)
      }
    }
  }
  return { hooks, namespaces }
}

function isEffectHookCall(node, bindings) {
  const callee = node.callee
  if (callee.type === 'Identifier') return bindings.hooks.has(callee.name)
  return (
    callee.type === 'MemberExpression' &&
    !callee.computed &&
    callee.object.type === 'Identifier' &&
    bindings.namespaces.has(callee.object.name) &&
    callee.property.type === 'Identifier' &&
    effectHookNames.has(callee.property.name)
  )
}

function effectHookName(node) {
  return node.callee.type === 'Identifier'
    ? node.callee.name
    : `${node.callee.object.name}.${node.callee.property.name}`
}

const noEffectInComponent = {
  meta: {
    type: 'suggestion',
    docs: {
      description: 'Keep useEffect/useLayoutEffect out of component modules; effects live in named use-*.ts hooks',
    },
    schema: [],
    messages: {
      component:
        '{{hook}} in a component module. Derive the value during render, do the work in the event handler, reset with a key, or move the synchronisation into a named use-*.ts hook. See https://react.dev/learn/you-might-not-need-an-effect and the react skill (.claude/skills/react/effects.md).',
    },
  },
  create(context) {
    const bindings = importedReactBindings(context.sourceCode.ast)
    return {
      CallExpression(node) {
        if (isEffectHookCall(node, bindings)) {
          context.report({ node: node.callee, messageId: 'component', data: { hook: effectHookName(node) } })
        }
      },
    }
  },
}

const noAsyncEffect = {
  meta: {
    type: 'problem',
    docs: { description: 'Forbid async callbacks and .then chains inside effect callbacks' },
    schema: [],
    messages: {
      async:
        'Async work inside {{hook}}: the setState after the await/then races unmounts and prop changes and is invisible to set-state-in-effect. Read remote data through a query atom or useRemoteQuery, or start the command from the event handler. See https://react.dev/learn/you-might-not-need-an-effect#fetching-data and the react skill (.claude/skills/react/effect-atoms.md).',
    },
  },
  create(context) {
    const bindings = importedReactBindings(context.sourceCode.ast)
    const reportInside = (callback, hook) => {
      const visit = node => {
        if (!node || typeof node.type !== 'string') return
        if (functionTypes.has(node.type) && node.async) {
          context.report({ node, messageId: 'async', data: { hook } })
          return
        }
        if (
          node.type === 'CallExpression' &&
          node.callee.type === 'MemberExpression' &&
          !node.callee.computed &&
          node.callee.property.type === 'Identifier' &&
          node.callee.property.name === 'then'
        ) {
          context.report({ node: node.callee.property, messageId: 'async', data: { hook } })
        }
        for (const key of context.sourceCode.visitorKeys[node.type] ?? []) {
          const child = node[key]
          if (Array.isArray(child)) child.forEach(visit)
          else visit(child)
        }
      }
      visit(callback)
    }
    return {
      CallExpression(node) {
        if (!isEffectHookCall(node, bindings)) return
        const callback = node.arguments[0]
        if (callback && functionTypes.has(callback.type)) reportInside(callback, effectHookName(node))
      },
    }
  },
}

// ── Effect idiom rules (docs/agents/effect.md) ──
// Each rule below is mechanical: it names one shape and, where the rewrite is
// provably equivalent, carries an ESLint fixer. Shapes the fixer cannot prove
// safe are still reported and left to a manual rewrite.

const functionNodeTypes = new Set(['ArrowFunctionExpression', 'FunctionExpression', 'FunctionDeclaration'])

function enclosingFunction(node) {
  let current = node.parent
  while (current && !functionNodeTypes.has(current.type)) current = current.parent
  return current
}

function walk(node, visitorKeys, visit) {
  if (!node || typeof node.type !== 'string') return
  if (visit(node) === false) return
  for (const key of visitorKeys[node.type] ?? []) {
    const child = node[key]
    if (Array.isArray(child)) child.forEach(item => walk(item, visitorKeys, visit))
    else walk(child, visitorKeys, visit)
  }
}

function commentsOutside(sourceCode, node, kept) {
  return sourceCode
    .getCommentsInside(node)
    .some(comment => !kept.some(range => comment.range[0] >= range[0] && comment.range[1] <= range[1]))
}

function pascalCase(text) {
  return text
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map(word => word[0].toUpperCase() + word.slice(1))
    .join('')
}

function namespaceText(sourceCode, callee) {
  return callee.type === 'MemberExpression' && !callee.computed ? sourceCode.getText(callee.object) : undefined
}

// ── prefer-catch-tags ──

function tagTest(test, param) {
  if (test.type === 'BinaryExpression' && ['===', '==', '!==', '!='].includes(test.operator)) {
    const sides = [test.left, test.right]
    const member = sides.find(
      side =>
        side.type === 'MemberExpression' &&
        !side.computed &&
        !side.optional &&
        side.object.type === 'Identifier' &&
        side.object.name === param &&
        side.property.type === 'Identifier' &&
        side.property.name === '_tag',
    )
    const literal = sides.find(side => side.type === 'Literal' && typeof side.value === 'string')
    if (!member || !literal) return undefined
    return { tags: [literal.value], positive: test.operator === '===' || test.operator === '==' }
  }
  if (test.type === 'LogicalExpression' && (test.operator === '||' || test.operator === '&&')) {
    const left = tagTest(test.left, param)
    const right = tagTest(test.right, param)
    if (!left || !right || left.positive !== right.positive) return undefined
    // a || b over positive tests and a && b over negated tests both name a tag set.
    if (left.positive !== (test.operator === '||')) return undefined
    return { tags: [...left.tags, ...right.tags], positive: left.positive }
  }
  return undefined
}

function isReasonTagMember(node, param) {
  return (
    node.type === 'MemberExpression' &&
    !node.computed &&
    !node.optional &&
    node.property.type === 'Identifier' &&
    node.property.name === '_tag' &&
    node.object.type === 'MemberExpression' &&
    !node.object.computed &&
    !node.object.optional &&
    node.object.object.type === 'Identifier' &&
    node.object.object.name === param &&
    node.object.property.type === 'Identifier' &&
    node.object.property.name === 'reason'
  )
}

// `error.reason._tag === 'NotFound'` (or an || of them), optionally pinned to one error tag with
// `error._tag === 'PlatformError' && ...`: the shape Effect.catchReason names.
function reasonTest(test, param) {
  if (test.type === 'BinaryExpression' && (test.operator === '===' || test.operator === '==')) {
    const member = [test.left, test.right].find(side => isReasonTagMember(side, param))
    const literal = [test.left, test.right].find(side => side.type === 'Literal' && typeof side.value === 'string')
    return member && literal ? { errorTag: undefined, reasons: [literal.value] } : undefined
  }
  if (test.type !== 'LogicalExpression') return undefined
  if (test.operator === '||') {
    const left = reasonTest(test.left, param)
    const right = reasonTest(test.right, param)
    if (!left || !right || left.errorTag || right.errorTag) return undefined
    return { errorTag: undefined, reasons: [...left.reasons, ...right.reasons] }
  }
  if (test.operator === '&&') {
    for (const [tagSide, reasonSide] of [
      [test.left, test.right],
      [test.right, test.left],
    ]) {
      const tag = tagTest(tagSide, param)
      const reason = reasonTest(reasonSide, param)
      if (tag?.positive && tag.tags.length === 1 && reason && !reason.errorTag)
        return { errorTag: tag.tags[0], reasons: reason.reasons }
    }
  }
  return undefined
}

function predicateExpression(predicate) {
  if (predicate.type !== 'ArrowFunctionExpression' && predicate.type !== 'FunctionExpression') return undefined
  if (predicate.params.length !== 1 || predicate.params[0].type !== 'Identifier') return undefined
  if (predicate.body.type !== 'BlockStatement') return predicate.body
  const [only] = predicate.body.body
  return predicate.body.body.length === 1 && only.type === 'ReturnStatement' ? (only.argument ?? undefined) : undefined
}

function isRefail(node, param, bindings) {
  return (
    node?.type === 'CallExpression' &&
    isEffectCall(node, 'fail', bindings) &&
    node.arguments.length === 1 &&
    node.arguments[0].type === 'Identifier' &&
    node.arguments[0].name === param
  )
}

function expressionBranches(expression, param, bindings) {
  if (isRefail(expression, param, bindings)) return []
  if (expression.type !== 'ConditionalExpression') return undefined
  const test = tagTest(expression.test, param)
  if (!test) return undefined
  if (test.positive) {
    const rest = expressionBranches(expression.alternate, param, bindings)
    return rest && [{ tags: test.tags, handler: expression.consequent }, ...rest]
  }
  if (!isRefail(expression.consequent, param, bindings)) return undefined
  return [{ tags: test.tags, handler: expression.alternate }]
}

function returnedHandler(statement) {
  if (statement.type === 'ReturnStatement' && statement.argument) return statement.argument
  if (statement.type === 'BlockStatement') {
    const last = statement.body.at(-1)
    if (last?.type === 'ReturnStatement')
      return statement.body.length === 1 && last.argument ? last.argument : statement
  }
  return undefined
}

function statementBranches(statements, param, bindings) {
  if (statements.length === 0) return undefined
  const [first, ...rest] = statements
  if (first.type === 'ReturnStatement')
    return rest.length === 0 && isRefail(first.argument, param, bindings) ? [] : undefined
  if (first.type === 'IfStatement') {
    const test = tagTest(first.test, param)
    if (!test || !test.positive) return undefined
    const handler = returnedHandler(first.consequent)
    if (!handler) return undefined
    const remaining = first.alternate ? [first.alternate, ...rest] : rest
    const unwrapped = remaining.length === 1 && remaining[0].type === 'BlockStatement' ? remaining[0].body : remaining
    const tail = statementBranches(unwrapped, param, bindings)
    return tail && [{ tags: test.tags, handler }, ...tail]
  }
  if (first.type === 'SwitchStatement') {
    const discriminant = first.discriminant
    if (
      discriminant.type !== 'MemberExpression' ||
      discriminant.computed ||
      discriminant.object.type !== 'Identifier' ||
      discriminant.object.name !== param ||
      discriminant.property.type !== 'Identifier' ||
      discriminant.property.name !== '_tag'
    )
      return undefined
    const branches = []
    let pending = []
    for (const switchCase of first.cases) {
      if (switchCase.test === null) {
        const fallback = switchCase.consequent
        if (fallback.length !== 1 || fallback[0].type !== 'ReturnStatement') return undefined
        if (!isRefail(fallback[0].argument, param, bindings)) return undefined
        if (pending.length > 0) return undefined
        continue
      }
      if (switchCase.test.type !== 'Literal' || typeof switchCase.test.value !== 'string') return undefined
      pending.push(switchCase.test.value)
      if (switchCase.consequent.length === 0) continue
      const statementsOfCase =
        switchCase.consequent.length === 1 && switchCase.consequent[0].type === 'BlockStatement'
          ? switchCase.consequent[0].body
          : switchCase.consequent
      const last = statementsOfCase.at(-1)
      if (last?.type !== 'ReturnStatement') return undefined
      branches.push({
        tags: pending,
        handler: statementsOfCase.length === 1 && last.argument ? last.argument : { statements: statementsOfCase },
      })
      pending = []
    }
    if (pending.length > 0) return undefined
    if (rest.length === 0) return branches
    if (rest.length === 1 && rest[0].type === 'ReturnStatement' && isRefail(rest[0].argument, param, bindings))
      return branches
    return undefined
  }
  return undefined
}

function handlerRanges(branches) {
  return branches.map(branch =>
    branch.handler.statements
      ? [branch.handler.statements[0].range[0], branch.handler.statements.at(-1).range[1]]
      : branch.handler.range,
  )
}

function handlerText(sourceCode, paramText, handler) {
  if (handler.statements) {
    const text = sourceCode.text.slice(handler.statements[0].range[0], handler.statements.at(-1).range[1])
    return paramText + ' => {\n' + text + '\n}'
  }
  if (handler.type === 'BlockStatement') return paramText + ' => ' + sourceCode.getText(handler)
  const body = sourceCode.getText(handler)
  const wrap = handler.type === 'ObjectExpression' || handler.type === 'SequenceExpression'
  return paramText + ' => ' + (wrap ? '(' + body + ')' : body)
}

const tagLiteral = tag => "'" + tag.replaceAll('\\', '\\\\').replaceAll("'", "\\'") + "'"
const tagKey = tag => (/^[A-Za-z_$][\w$]*$/.test(tag) ? tag : tagLiteral(tag))
const tagsArgument = tags => (tags.length === 1 ? tagLiteral(tags[0]) : '[' + tags.map(tagLiteral).join(', ') + ']')

function isTaggedPredicate(node) {
  if (node.type !== 'CallExpression' || node.arguments.length !== 1) return undefined
  const [tag] = node.arguments
  if (tag.type !== 'Literal' || typeof tag.value !== 'string') return undefined
  const callee = node.callee
  const name =
    callee.type === 'Identifier'
      ? callee.name
      : callee.type === 'MemberExpression' && !callee.computed && callee.property.type === 'Identifier'
        ? callee.property.name
        : undefined
  return name === 'isTagged' ? [tag.value] : undefined
}

const preferCatchTags = {
  meta: {
    type: 'suggestion',
    fixable: 'code',
    docs: { description: 'Prefer Effect.catchTag / catchTags over catch callbacks that only switch on error._tag' },
    schema: [],
    messages: {
      catchTag:
        'This {{method}} only discriminates on the error _tag. Use Effect.catchTag(tag, handler) or Effect.catchTags({ Tag: handler }); errors with other tags pass through unchanged.',
      catchReason:
        "This {{method}} only discriminates on error.reason._tag. Use Effect.catchReason('ErrorTag', 'ReasonTag', handler) (Effect.catchReasons for several); other reasons and other errors pass through unchanged.",
    },
  },
  create(context) {
    const bindings = importedEffectBindings(context.sourceCode.ast)
    const sourceCode = context.sourceCode
    return {
      CallExpression(node) {
        const method = calledEffectMethod(node, bindings)
        if (method !== 'catch' && method !== 'catchAll' && method !== 'catchIf') return
        const namespace = namespaceText(sourceCode, node.callee)
        const report = fix => context.report({ node, messageId: 'catchTag', data: { method: 'Effect.' + method }, fix })

        if (method === 'catchIf') {
          if (node.arguments.length < 2) return
          const reasonPredicate = node.arguments
            .slice(0, 2)
            .find(argument => predicateExpression(argument) !== undefined)
          const reason =
            reasonPredicate && reasonTest(predicateExpression(reasonPredicate), reasonPredicate.params[0].name)
          if (reason) {
            // The fix needs the error tag, which only the predicate can name without type information, and
            // a handler that ignores its argument: catchReason passes it the reason, not the error.
            const handler = node.arguments[1]
            const safe =
              node.arguments.length === 2 &&
              reasonPredicate === node.arguments[0] &&
              reason.errorTag !== undefined &&
              reason.reasons.length === 1 &&
              namespace !== undefined &&
              (handler.type === 'ArrowFunctionExpression' || handler.type === 'FunctionExpression') &&
              handler.params.length === 0 &&
              sourceCode.getCommentsInside(reasonPredicate).length === 0
            context.report({
              node,
              messageId: 'catchReason',
              data: { method: 'Effect.' + method },
              fix: safe
                ? fixer => [
                    fixer.replaceText(node.callee.property, 'catchReason'),
                    fixer.replaceText(
                      reasonPredicate,
                      tagLiteral(reason.errorTag) + ', ' + tagLiteral(reason.reasons[0]),
                    ),
                  ]
                : null,
            })
            return
          }
          const predicate = node.arguments.at(-2)
          let tags = isTaggedPredicate(predicate)
          if (
            !tags &&
            (predicate.type === 'ArrowFunctionExpression' || predicate.type === 'FunctionExpression') &&
            predicate.params.length === 1 &&
            predicate.params[0].type === 'Identifier'
          ) {
            const expression =
              predicate.body.type === 'BlockStatement'
                ? predicate.body.body.length === 1 && predicate.body.body[0].type === 'ReturnStatement'
                  ? predicate.body.body[0].argument
                  : undefined
                : predicate.body
            const test = expression && tagTest(expression, predicate.params[0].name)
            if (test?.positive) tags = test.tags
          }
          if (!tags) return
          const safe = namespace !== undefined && sourceCode.getCommentsInside(predicate).length === 0
          report(
            safe
              ? fixer => [
                  fixer.replaceText(node.callee.property, 'catchTag'),
                  fixer.replaceText(predicate, tagsArgument(tags)),
                ]
              : null,
          )
          return
        }

        const callback = node.arguments.at(-1)
        if (!callback || (callback.type !== 'ArrowFunctionExpression' && callback.type !== 'FunctionExpression')) return
        if (callback.async || callback.generator || callback.params.length !== 1) return
        if (callback.params[0].type !== 'Identifier') return
        const param = callback.params[0].name
        if (
          callback.body.type === 'ConditionalExpression' &&
          reasonTest(callback.body.test, param) &&
          isRefail(callback.body.alternate, param, bindings)
        ) {
          context.report({ node, messageId: 'catchReason', data: { method: 'Effect.' + method } })
          return
        }
        const branches =
          callback.body.type === 'BlockStatement'
            ? statementBranches(callback.body.body, param, bindings)
            : expressionBranches(callback.body, param, bindings)
        if (!branches || branches.length === 0) return

        const allTags = branches.flatMap(branch => branch.tags)
        const distinct = new Set(allTags).size === allTags.length
        const single = branches.length === 1
        const fixable =
          namespace !== undefined &&
          callback.type === 'ArrowFunctionExpression' &&
          distinct &&
          (single || branches.every(branch => branch.tags.length === 1)) &&
          !commentsOutside(sourceCode, callback, handlerRanges(branches))
        if (!fixable) {
          report(null)
          return
        }
        const paramText = sourceCode.getText(callback.params[0])
        const paramSource = callback.params[0].typeAnnotation ? '(' + paramText + ')' : paramText
        report(fixer => {
          if (single) {
            return [
              fixer.replaceText(node.callee.property, 'catchTag'),
              fixer.replaceText(
                callback,
                tagsArgument(branches[0].tags) + ', ' + handlerText(sourceCode, paramSource, branches[0].handler),
              ),
            ]
          }
          const entries = branches.map(
            branch => tagKey(branch.tags[0]) + ': ' + handlerText(sourceCode, paramSource, branch.handler),
          )
          return [
            fixer.replaceText(node.callee.property, 'catchTags'),
            fixer.replaceText(callback, '{ ' + entries.join(', ') + ' }'),
          ]
        })
      },
    }
  },
}

// ── prefer-effect-fn ──

function genCallOf(expression, bindings) {
  let gen = expression
  let pipe
  if (
    expression.type === 'CallExpression' &&
    expression.callee.type === 'MemberExpression' &&
    !expression.callee.computed &&
    expression.callee.property.type === 'Identifier' &&
    expression.callee.property.name === 'pipe'
  ) {
    gen = expression.callee.object
    pipe = expression.arguments
  }
  if (gen.type !== 'CallExpression' || !isEffectCall(gen, 'gen', bindings)) return undefined
  if (gen.arguments.length !== 1) return undefined
  const body = gen.arguments[0]
  if (body.type !== 'FunctionExpression' || !body.generator || body.async || body.params.length > 0) return undefined
  return { gen, body, pipe }
}

function returnedExpression(fn) {
  if (fn.body.type !== 'BlockStatement') return fn.body
  return fn.body.body.length === 1 && fn.body.body[0].type === 'ReturnStatement' ? fn.body.body[0].argument : undefined
}

function exportedLocalNames(program) {
  const names = new Set()
  for (const statement of program.body) {
    if (statement.type !== 'ExportNamedDeclaration' || statement.source) continue
    for (const specifier of statement.specifiers)
      if (specifier.local.type === 'Identifier') names.add(specifier.local.name)
  }
  return names
}

function moduleSpanPrefix(filename) {
  const parts = filename.replaceAll('\\', '/').split('/')
  const base = parts.at(-1).replace(/\.[cm]?[jt]sx?$/, '')
  return pascalCase(base === 'index' ? (parts.at(-2) ?? base) : base)
}

const literalDefault = node =>
  node.type === 'Literal' ||
  (node.type === 'TemplateLiteral' && node.expressions.length === 0) ||
  (node.type === 'Identifier' && node.name === 'undefined') ||
  (node.type === 'UnaryExpression' && node.argument.type === 'Literal') ||
  (node.type === 'ArrayExpression' && node.elements.length === 0) ||
  (node.type === 'ObjectExpression' && node.properties.length === 0)

function patternNames(pattern, names = new Set()) {
  if (!pattern) return names
  if (pattern.type === 'Identifier') names.add(pattern.name)
  else if (pattern.type === 'AssignmentPattern') patternNames(pattern.left, names)
  else if (pattern.type === 'RestElement') patternNames(pattern.argument, names)
  else if (pattern.type === 'ArrayPattern') pattern.elements.forEach(element => patternNames(element, names))
  else if (pattern.type === 'ObjectPattern')
    pattern.properties.forEach(property =>
      patternNames(property.type === 'RestElement' ? property : property.value, names),
    )
  else if (pattern.type === 'TSParameterProperty') patternNames(pattern.parameter, names)
  return names
}

function defaultsAreLiteral(pattern) {
  if (!pattern) return true
  if (pattern.type === 'AssignmentPattern') return literalDefault(pattern.right) && defaultsAreLiteral(pattern.left)
  if (pattern.type === 'RestElement') return defaultsAreLiteral(pattern.argument)
  if (pattern.type === 'ArrayPattern') return pattern.elements.every(defaultsAreLiteral)
  if (pattern.type === 'ObjectPattern')
    return pattern.properties.every(property =>
      defaultsAreLiteral(property.type === 'RestElement' ? property : property.value),
    )
  return true
}

function signatureType(sourceCode, fn, returnType) {
  const typeParameters = fn.typeParameters ? sourceCode.getText(fn.typeParameters) : ''
  const params = []
  for (const [index, param] of fn.params.entries()) {
    if (param.type === 'Identifier') {
      if (!param.typeAnnotation) return undefined
      params.push(sourceCode.getText(param))
    } else if (param.type === 'RestElement') {
      if (!param.typeAnnotation || param.argument.type !== 'Identifier') return undefined
      params.push('...' + param.argument.name + sourceCode.getText(param.typeAnnotation))
    } else if (param.type === 'AssignmentPattern' || !param.typeAnnotation) {
      return undefined
    } else {
      params.push('arg' + index + sourceCode.getText(param.typeAnnotation))
    }
  }
  return typeParameters + '(' + params.join(', ') + ') => ' + sourceCode.getText(returnType)
}

const preferEffectFn = {
  meta: {
    type: 'suggestion',
    fixable: 'code',
    docs: { description: 'Prefer Effect.fn for exported functions that only return Effect.gen' },
    schema: [],
    messages: {
      effectFn:
        "Exported function '{{name}}' only returns Effect.gen. Write it as Effect.fn('{{span}}')(function* (args) { ... }) so every call gets a span and a stack frame.",
    },
  },
  create(context) {
    const sourceCode = context.sourceCode
    const program = sourceCode.ast
    const bindings = importedEffectBindings(program)
    const exported = exportedLocalNames(program)
    const prefix = moduleSpanPrefix(context.filename)
    const overloaded = new Set(
      program.body
        .map(statement => (statement.type === 'ExportNamedDeclaration' ? statement.declaration : statement))
        .filter(statement => statement?.type === 'TSDeclareFunction' && statement.id)
        .map(statement => statement.id.name),
    )

    function isExported(declaration) {
      const parent = declaration.parent
      if (parent.type === 'ExportNamedDeclaration') return true
      return parent.type === 'Program' && exported.has(declaration.id?.name ?? '')
    }

    function usedBeforeDeclaration(name, declaration) {
      let early = false
      walk(program, sourceCode.visitorKeys, node => {
        if (early || node.range[0] >= declaration.range[0]) return false
        if (functionNodeTypes.has(node.type)) return false
        if (node.type === 'Identifier' && node.name === name) early = true
        return undefined
      })
      return early
    }

    function check(name, fn, declaration) {
      if (fn.async || fn.generator) return
      const expression = returnedExpression(fn)
      if (!expression) return
      const shape = genCallOf(expression, bindings)
      if (!shape) return
      const span = prefix + '.' + name
      const namespace = namespaceText(sourceCode, shape.gen.callee)
      let unsafe = namespace === undefined || overloaded.has(name)
      walk(fn, sourceCode.visitorKeys, node => {
        if (node.type === 'ThisExpression' || (node.type === 'Identifier' && node.name === 'arguments')) unsafe = true
        if (node !== fn && (node.type === 'FunctionExpression' || node.type === 'FunctionDeclaration')) {
          if (node !== shape.body) return false
        }
        return undefined
      })
      if (!fn.params.every(defaultsAreLiteral)) unsafe = true
      const paramNames = new Set()
      fn.params.forEach(param => patternNames(param, paramNames))
      for (const argument of shape.pipe ?? []) {
        if (argument.type === 'SpreadElement') unsafe = true
        walk(argument, sourceCode.visitorKeys, node => {
          if (node.type === 'Identifier' && paramNames.has(node.name)) unsafe = true
        })
      }
      const kept = [
        shape.body.body.range,
        ...fn.params.map(param => param.range),
        ...(shape.pipe ?? []).map(a => a.range),
      ]
      if (fn.returnType) kept.push(fn.returnType.range)
      if (fn.typeParameters) kept.push(fn.typeParameters.range)
      if (commentsOutside(sourceCode, fn, kept)) unsafe = true
      const annotation = fn.returnType ? signatureType(sourceCode, fn, fn.returnType.typeAnnotation) : ''
      if (annotation === undefined) unsafe = true
      if (declaration.type === 'FunctionDeclaration' && usedBeforeDeclaration(name, declaration)) unsafe = true

      context.report({
        node: declaration.type === 'FunctionDeclaration' ? declaration.id : declaration.id,
        messageId: 'effectFn',
        data: { name, span },
        fix: unsafe
          ? null
          : fixer => {
              const typeParameters = fn.typeParameters ? ' ' + sourceCode.getText(fn.typeParameters) : ' '
              const params = fn.params.map(param => sourceCode.getText(param)).join(', ')
              const pipes = (shape.pipe ?? []).map(argument => ', ' + sourceCode.getText(argument)).join('')
              const replacement =
                namespace +
                '.fn(' +
                tagLiteral(span) +
                ')(function*' +
                typeParameters +
                '(' +
                params +
                ') ' +
                sourceCode.getText(shape.body.body) +
                pipes +
                ')'
              const typed = annotation ? ': ' + annotation : ''
              if (declaration.type === 'FunctionDeclaration') {
                return fixer.replaceText(declaration, 'const ' + name + typed + ' = ' + replacement)
              }
              return [
                ...(typed ? [fixer.insertTextAfter(declaration.id, typed)] : []),
                fixer.replaceText(fn, replacement),
              ]
            },
      })
    }

    return {
      'Program > FunctionDeclaration, Program > ExportNamedDeclaration > FunctionDeclaration'(node) {
        if (!node.id || !isExported(node)) return
        check(node.id.name, node, node)
      },
      'Program > VariableDeclaration[kind="const"] > VariableDeclarator, Program > ExportNamedDeclaration > VariableDeclaration[kind="const"] > VariableDeclarator'(
        node,
      ) {
        if (node.id.type !== 'Identifier' || node.id.typeAnnotation || !node.init) return
        if (node.init.type !== 'ArrowFunctionExpression' && node.init.type !== 'FunctionExpression') return
        const declaration = node.parent
        const exportedDeclaration = declaration.parent.type === 'ExportNamedDeclaration' || exported.has(node.id.name)
        if (!exportedDeclaration) return
        check(node.id.name, node.init, node)
      },
    }
  },
}

// ── no-inline-schema-compile ──

const schemaCompileMethods = /^(?:is|asserts|(?:decode|encode)(?:Unknown)?(?:Effect|Exit|Option|Result|Promise|Sync))$/

function importedSchemaBindings(program) {
  const namespaces = new Set()
  const barrels = new Set()
  const methods = new Map()
  for (const declaration of program.body) {
    if (declaration.type !== 'ImportDeclaration' || declaration.importKind === 'type') continue
    const source = declaration.source.value
    if (source !== 'effect' && source !== 'effect/Schema') continue
    for (const specifier of declaration.specifiers) {
      if (specifier.type === 'ImportNamespaceSpecifier' || specifier.type === 'ImportDefaultSpecifier') {
        if (source === 'effect/Schema') namespaces.add(specifier.local.name)
        else barrels.add(specifier.local.name)
      } else if (specifier.type === 'ImportSpecifier' && specifier.importKind !== 'type') {
        const imported = specifier.imported.name ?? specifier.imported.value
        if (source === 'effect' && imported === 'Schema') namespaces.add(specifier.local.name)
        else if (source === 'effect/Schema') methods.set(specifier.local.name, imported)
      }
    }
  }
  return { namespaces, barrels, methods }
}

function schemaMember(callee, bindings) {
  if (callee.type === 'Identifier') return bindings.methods.get(callee.name)
  if (callee.type !== 'MemberExpression' || callee.computed || callee.property.type !== 'Identifier') return undefined
  const object = callee.object
  if (object.type === 'Identifier' && bindings.namespaces.has(object.name)) return callee.property.name
  if (
    object.type === 'MemberExpression' &&
    !object.computed &&
    object.object.type === 'Identifier' &&
    bindings.barrels.has(object.object.name) &&
    object.property.type === 'Identifier' &&
    object.property.name === 'Schema'
  )
    return callee.property.name
  return undefined
}

function moduleVariable(sourceCode, identifier) {
  let scope = sourceCode.getScope(identifier)
  while (scope) {
    const variable = scope.set.get(identifier.name)
    if (variable) return scope.type === 'module' || scope.type === 'global' ? variable : null
    scope = scope.upper
  }
  return undefined
}

function stableModuleValue(sourceCode, node, schemaBindings, declarations) {
  switch (node.type) {
    case 'Literal':
      return true
    case 'TemplateLiteral':
      return node.expressions.length === 0
    case 'UnaryExpression':
      return stableModuleValue(sourceCode, node.argument, schemaBindings, declarations)
    case 'Identifier': {
      if (node.name === 'undefined') return true
      const variable = moduleVariable(sourceCode, node)
      if (!variable) return false
      const definition = variable.defs[0]
      if (!definition) return false
      if (definition.type === 'ImportBinding') return true
      if (definition.type === 'Variable' && definition.parent.kind === 'const') {
        declarations.push(definition.parent)
        return true
      }
      if (definition.type === 'ClassName') {
        declarations.push(definition.node)
        return true
      }
      return false
    }
    case 'MemberExpression':
      return (
        !node.computed && !node.optional && stableModuleValue(sourceCode, node.object, schemaBindings, declarations)
      )
    case 'ArrayExpression':
      return node.elements.every(
        element =>
          element &&
          element.type !== 'SpreadElement' &&
          stableModuleValue(sourceCode, element, schemaBindings, declarations),
      )
    case 'ObjectExpression':
      return node.properties.every(
        property =>
          property.type === 'Property' &&
          !property.computed &&
          property.kind === 'init' &&
          !property.method &&
          stableModuleValue(sourceCode, property.value, schemaBindings, declarations),
      )
    case 'CallExpression':
      // Schema constructors (Schema.Array(Item), Schema.Struct({...})) are pure.
      return (
        schemaMember(node.callee, schemaBindings) !== undefined &&
        !schemaCompileMethods.test(schemaMember(node.callee, schemaBindings)) &&
        node.arguments.every(
          argument =>
            argument.type !== 'SpreadElement' && stableModuleValue(sourceCode, argument, schemaBindings, declarations),
        )
      )
    default:
      return false
  }
}

function topLevelStatement(node) {
  let current = node
  while (current.parent && current.parent.type !== 'Program') current = current.parent
  return current
}

// Hoisted names read as intent: the verb (decode, encode, is, assert) plus the schema's noun, so
// Schema.decodeUnknownSync(sessionSchema) becomes decodeSession. The call's type already says Sync,
// Effect or Option; the result kind is only appended when the short name is taken.
function compileVerb(method) {
  if (method === 'is') return 'is'
  if (method === 'asserts') return 'assert'
  return method.startsWith('decode') ? 'decode' : 'encode'
}

function schemaNoun(name) {
  const stem = name.replace(/_?SCHEMA$/, '').replace(/Schema$/, '')
  if (/^[A-Z0-9_]+$/.test(stem)) return pascalCase(stem.toLowerCase())
  return stem ? stem[0].toUpperCase() + stem.slice(1) : ''
}

function referenceNoun(node, schemaBindings) {
  if (node.type === 'Identifier') return schemaNoun(node.name)
  if (node.type === 'MemberExpression' && !node.computed && node.property.type === 'Identifier') {
    const head = schemaBindings.namespaces.has(node.object.name ?? '') ? '' : referenceNoun(node.object, schemaBindings)
    return head === undefined ? undefined : head + schemaNoun(node.property.name)
  }
  return undefined
}

function argumentNoun(argument, sourceCode, schemaBindings) {
  const reference = referenceNoun(argument, schemaBindings)
  if (reference) return reference
  if (argument.type === 'CallExpression' && argument.arguments.length === 1) {
    const member = schemaMember(argument.callee, schemaBindings)
    const inner = argumentNoun(argument.arguments[0], sourceCode, schemaBindings)
    if (member === 'fromJsonString') return inner + 'Json'
    if (member === 'Array' || member === 'mutable') return inner.endsWith('List') ? inner : inner + 'List'
  }
  // An inline schema has no name to borrow: spell out its identifiers and leave a better name to a person.
  const words = []
  walk(argument, sourceCode.visitorKeys, node => {
    if (node.type === 'Identifier' && !/^(Schema|S)$/.test(node.name)) words.push(schemaNoun(node.name))
  })
  return pascalCase(words.filter(Boolean).join(' ')) || 'Schema'
}

function hoistedName(method, argument, sourceCode, schemaBindings, taken) {
  const base = compileVerb(method) + argumentNoun(argument, sourceCode, schemaBindings)
  const kind = method.match(/(?:Effect|Exit|Option|Result|Promise|Sync)$/)?.[0] ?? ''
  for (const candidate of [base, base + kind]) if (!taken.has(candidate)) return candidate
  let name = base + kind + 2
  for (let index = 3; taken.has(name); index++) name = base + kind + index
  return name
}

const noInlineSchemaCompile = {
  meta: {
    type: 'suggestion',
    fixable: 'code',
    docs: { description: 'Compile Schema decoders, encoders and guards once at module level' },
    schema: [],
    messages: {
      hoist:
        'Schema.{{method}} compiles a codec on every call of the enclosing function. Hoist it to a module-level const named for its intent (const decodeSession = Schema.{{method}}(sessionSchema)) and call that.',
    },
  },
  create(context) {
    const sourceCode = context.sourceCode
    const program = sourceCode.ast
    const schemaBindings = importedSchemaBindings(program)
    if (schemaBindings.namespaces.size + schemaBindings.barrels.size + schemaBindings.methods.size === 0) return {}
    let taken
    const takenNames = () => {
      if (!taken) {
        taken = new Set()
        walk(program, sourceCode.visitorKeys, node => {
          if (node.type === 'Identifier') taken.add(node.name)
        })
      }
      return taken
    }
    const hoisted = new Map()
    for (const statement of program.body) {
      if (statement.type !== 'VariableDeclaration' && statement.type !== 'ExportNamedDeclaration') continue
      const declaration = statement.type === 'ExportNamedDeclaration' ? statement.declaration : statement
      if (declaration?.type !== 'VariableDeclaration' || declaration.kind !== 'const') continue
      for (const declarator of declaration.declarations) {
        if (declarator.id.type === 'Identifier' && declarator.init && !declarator.id.typeAnnotation)
          hoisted.set(sourceCode.getText(declarator.init), declarator.id.name)
      }
    }
    const lastImport = program.body.filter(statement => statement.type === 'ImportDeclaration').at(-1)

    return {
      CallExpression(node) {
        const method = schemaMember(node.callee, schemaBindings)
        if (!method || !schemaCompileMethods.test(method)) return
        if (node.arguments.length === 0 || !enclosingFunction(node)) return
        const declarations = []
        const stable = node.arguments.every(
          argument =>
            argument.type !== 'SpreadElement' && stableModuleValue(sourceCode, argument, schemaBindings, declarations),
        )
        if (!stable) return
        const callText = sourceCode.getText(node)
        const insertAfter = [lastImport, ...declarations.map(topLevelStatement)]
          .filter(Boolean)
          .reduce(
            (latest, statement) => (!latest || statement.range[1] > latest.range[1] ? statement : latest),
            undefined,
          )
        const owner = topLevelStatement(node)
        // The hoisted const must sit above the code that reads it. A call inside
        // the declaring statement itself (a schema whose own body compiles it) is
        // left to a manual rewrite.
        const fixable = insertAfter !== owner && (!insertAfter || insertAfter.range[1] <= owner.range[0])
        context.report({
          node,
          messageId: 'hoist',
          data: { method },
          fix: !fixable
            ? null
            : fixer => {
                const existing = hoisted.get(callText)
                if (existing) return fixer.replaceText(node, existing)
                const name = hoistedName(method, node.arguments[0], sourceCode, schemaBindings, takenNames())
                takenNames().add(name)
                const declaration = '\nconst ' + name + ' = ' + callText
                return [
                  insertAfter
                    ? fixer.insertTextAfter(insertAfter, insertAfter === lastImport ? '\n' + declaration : declaration)
                    : fixer.insertTextBeforeRange([program.range[0], program.range[0]], declaration.slice(1) + '\n'),
                  fixer.replaceText(node, name),
                ]
              },
        })
      },
    }
  },
}

// ── Retired and replaced APIs ──

const noCheckScanAbort = {
  meta: {
    type: 'problem',
    docs: { description: 'Forbid checkScanAbort; scans stop through fiber interruption' },
    schema: [],
    messages: {
      retired:
        'checkScanAbort is retired: a scan stops when its fiber is interrupted. Keep the work interruptible (Effect.interruptible, scoped resources) instead of polling an abort flag.',
    },
  },
  create(context) {
    // An import specifier's imported and local names can be one node range; report it once.
    const reported = new Set()
    return {
      Identifier(node) {
        if (node.name !== 'checkScanAbort' || reported.has(node.range[0])) return
        reported.add(node.range[0])
        context.report({ node, messageId: 'retired' })
      },
    }
  },
}

const noWriteFileSync = {
  meta: {
    type: 'problem',
    docs: { description: 'Forbid fs.writeFileSync in application source' },
    schema: [],
    messages: {
      sync: 'writeFileSync blocks the event loop and is not atomic. Write through the FileSystem service, or writeFileAtomic (infrastructure/filesystem/atomic-write.ts) for files read back later.',
    },
  },
  create(context) {
    const reported = new Set()
    return {
      'Identifier[name="writeFileSync"]'(node) {
        if (reported.has(node.range[0])) return
        reported.add(node.range[0])
        context.report({ node, messageId: 'sync' })
      },
      'Literal[value="writeFileSync"]'(node) {
        if (node.parent.type === 'MemberExpression' && node.parent.computed) context.report({ node, messageId: 'sync' })
      },
    }
  },
}

function isFiberType(node) {
  if (node?.type !== 'TSTypeReference') return false
  const name = node.typeName
  if (name.type === 'Identifier') return /^(Fiber|RuntimeFiber)$/.test(name.name)
  return (
    name.type === 'TSQualifiedName' &&
    name.left.type === 'Identifier' &&
    name.left.name === 'Fiber' &&
    /^(Fiber|RuntimeFiber)$/.test(name.right.name)
  )
}

function fiberCollection(typeName, typeArguments) {
  const params = typeArguments?.params ?? []
  if (typeName === 'Set') return isFiberType(params[0])
  if (typeName === 'Map') return isFiberType(params[1])
  return false
}

const noFiberCollection = {
  meta: {
    type: 'problem',
    docs: { description: 'Forbid hand-kept Set/Map collections of fibers' },
    schema: [],
    messages: {
      fiberSet:
        'A hand-kept {{collection}} of fibers leaks them when its owner forgets to interrupt. Use FiberSet (or FiberMap for keyed fibers): it is scoped, drops finished fibers and interrupts the rest on close.',
    },
  },
  create(context) {
    const check = (node, callee, typeArguments) => {
      if (callee.type !== 'Identifier') return
      if (fiberCollection(callee.name, typeArguments))
        context.report({ node, messageId: 'fiberSet', data: { collection: callee.name } })
    }
    return {
      NewExpression(node) {
        check(node, node.callee, node.typeArguments ?? node.typeParameters)
      },
      TSTypeReference(node) {
        check(node, node.typeName, node.typeArguments ?? node.typeParameters)
      },
    }
  },
}

export const effectLintPlugin = {
  meta: { name: 'watchtower-effect-lint' },
  rules: {
    'no-bare-throw-in-sync': noBareThrowInEffectSync,
    'no-run-outside-composition-root': noRunOutsideCompositionRoot,
    'no-effect-in-component': noEffectInComponent,
    'no-async-effect': noAsyncEffect,
    'prefer-catch-tags': preferCatchTags,
    'prefer-effect-fn': preferEffectFn,
    'no-inline-schema-compile': noInlineSchemaCompile,
    'no-check-scan-abort': noCheckScanAbort,
    'no-write-file-sync': noWriteFileSync,
    'no-fiber-collection': noFiberCollection,
  },
}
