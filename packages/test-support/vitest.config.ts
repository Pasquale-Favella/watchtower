import { defineProject } from 'vitest/config'

import { projectTestOptions } from '../../vitest.shared'

export default defineProject({ test: projectTestOptions('test-support', import.meta.dirname) })
