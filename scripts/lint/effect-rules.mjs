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
    const normalized = filename.includes('/src/') ? filename.slice(filename.indexOf('/src/') + 1) : filename
    const relative = normalized.replace(/^\/+/, '')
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

export const effectLintPlugin = {
  meta: { name: 'watchtower-effect-lint' },
  rules: {
    'no-bare-throw-in-sync': noBareThrowInEffectSync,
    'no-run-outside-composition-root': noRunOutsideCompositionRoot,
    'no-effect-in-component': noEffectInComponent,
    'no-async-effect': noAsyncEffect,
  },
}
