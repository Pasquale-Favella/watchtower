import type { SqliteMigration } from '../../sqlite-migrations.js'
import { migration as migration001 } from './001_workspace_operational_state.js'
import { migration as migration002 } from './002_scope_native_session_identity_to_connection.js'
import { migration as migration003 } from './003_persist_retired_worker_epoch.js'
import { migration as migration004 } from './004_persist_driver_event_identity.js'
import { migration as migration005 } from './005_project_driver_request_state.js'
import { migration as migration006 } from './006_durable_workspace_delivery_and_follow_up.js'
import { migration as migration007 } from './007_persist_workspace_owner_epoch_counter.js'
import { migration as migration008 } from './008_persist_workspace_promotion_receipts.js'
import { migration as migration009 } from './009_persist_prompt_attachment_snapshots.js'
import { migration as migration010 } from './010_persist_run_access_mode.js'
import { migration as migration011 } from './011_hold_follow_up_queue_until_explicit_resume.js'
import { migration as migration012 } from './012_persist_agent_config_values.js'
import { migration as migration013 } from './013_index_agent_runs_by_task_runtime.js'
import { migration as migration014 } from './014_index_execution_events_by_task_activity.js'
import { migration as migration015 } from './015_side_chat_bring_back.js'
import { migration as migration016 } from './016_agent_started_delegated_tasks.js'
import { migration as migration017 } from './017_repair_side_chat_schema.js'
import { migration as migration018 } from './018_chat_messages.js'
import { migration as migration019 } from './019_plain_reference_titles.js'
import { migration as migration020 } from './020_workspace_effect_outbox.js'
import { migration as migration021 } from './021_chat_openings.js'
import { migration as migration022 } from './022_conversation_forks.js'
import { migration as migration023 } from './023_director.js'
import { migration as migration024 } from './024_schedules.js'
import { migration as migration025 } from './025_automations.js'
import { migration as migration026 } from './026_director_learning.js'

// A recorded migration is identified by its version and name: never rename, reorder or remove an entry, only append.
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
  migration023,
  migration024,
  migration025,
  migration026,
]
