# Provider facts

Watchtower must keep working when agents, models and providers change without a release of ours, so it
discovers their facts at run time instead of hardcoding them.

- Read models, effort levels, defaults, sign-in methods and features from what the agent or provider
  declares. Do not keep tables of them, and do not branch on a harness name, model id or version.
- Show and pass on a value we do not know. Keep "none" distinct from "unknown", and never fill a gap with
  another model's or provider's value.
- Keep what is specific to a provider in its infrastructure driver. Every consumer reads the same
  normalized source.
- When a fixed value is unavoidable, such as an executable name or a documented environment variable,
  define it once and say why.
