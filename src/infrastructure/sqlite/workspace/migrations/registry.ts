import type { SqliteMigration } from '@/infrastructure/sqlite/sqlite-migrations.js'
import { migration as migration001 } from '@/infrastructure/sqlite/workspace/migrations/001_workspace_operational_state.js'
import { migration as migration002 } from '@/infrastructure/sqlite/workspace/migrations/002_scope_native_session_identity_to_connection.js'
import { migration as migration003 } from '@/infrastructure/sqlite/workspace/migrations/003_persist_retired_worker_epoch.js'
import { migration as migration004 } from '@/infrastructure/sqlite/workspace/migrations/004_persist_driver_event_identity.js'
import { migration as migration005 } from '@/infrastructure/sqlite/workspace/migrations/005_project_driver_request_state.js'
import { migration as migration006 } from '@/infrastructure/sqlite/workspace/migrations/006_durable_workspace_delivery_and_follow_up.js'
import { migration as migration007 } from '@/infrastructure/sqlite/workspace/migrations/007_persist_workspace_owner_epoch_counter.js'
import { migration as migration008 } from '@/infrastructure/sqlite/workspace/migrations/008_persist_workspace_promotion_receipts.js'
import { migration as migration009 } from '@/infrastructure/sqlite/workspace/migrations/009_persist_prompt_attachment_snapshots.js'
import { migration as migration010 } from '@/infrastructure/sqlite/workspace/migrations/010_persist_run_access_mode.js'
import { migration as migration011 } from '@/infrastructure/sqlite/workspace/migrations/011_hold_follow_up_queue_until_explicit_resume.js'
import { migration as migration012 } from '@/infrastructure/sqlite/workspace/migrations/012_persist_agent_config_values.js'
import { migration as migration013 } from '@/infrastructure/sqlite/workspace/migrations/013_index_agent_runs_by_task_runtime.js'
import { migration as migration014 } from '@/infrastructure/sqlite/workspace/migrations/014_index_execution_events_by_task_activity.js'
import { migration as migration015 } from '@/infrastructure/sqlite/workspace/migrations/015_side_chat_bring_back.js'
import { migration as migration016 } from '@/infrastructure/sqlite/workspace/migrations/016_agent_started_delegated_tasks.js'
import { migration as migration017 } from '@/infrastructure/sqlite/workspace/migrations/017_repair_side_chat_schema.js'
import { migration as migration018 } from '@/infrastructure/sqlite/workspace/migrations/018_chat_messages.js'
import { migration as migration019 } from '@/infrastructure/sqlite/workspace/migrations/019_plain_reference_titles.js'
import { migration as migration020 } from '@/infrastructure/sqlite/workspace/migrations/020_workspace_effect_outbox.js'
import { migration as migration021 } from '@/infrastructure/sqlite/workspace/migrations/021_chat_openings.js'
import { migration as migration022 } from '@/infrastructure/sqlite/workspace/migrations/022_conversation_forks.js'

// Every workspace migration in the order it runs. A recorded migration is identified by its version and name, so an
// entry is never renamed, reordered or removed: a schema change is a new file appended at the end.
export const workspaceMigrations: readonly SqliteMigration[] = [
  migration001,
  migration002,
  migration003,
  migration004,
  migration005,
  migration006,
  migration007,
  migration008,
  migration009,
  migration010,
  migration011,
  migration012,
  migration013,
  migration014,
  migration015,
  migration016,
  migration017,
  migration018,
  migration019,
  migration020,
  migration021,
  migration022,
]
