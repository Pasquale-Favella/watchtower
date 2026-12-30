import { defineProject } from 'vitest/config'

import { projectTestOptions } from '../../vitest.shared'

export default defineProject({ test: projectTestOptions('cli', import.meta.dirname) })
