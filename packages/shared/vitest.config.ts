import { defineProject } from 'vitest/config'

import { projectTestOptions } from '../../vitest.shared'

export default defineProject({ test: projectTestOptions('shared', import.meta.dirname) })
