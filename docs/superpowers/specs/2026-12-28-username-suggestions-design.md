# Username suggestions — design

Approved in conversation on 2026-12-28. Builds on [Candidate usernames](2026-12-27-candidate-usernames-design.md).

## Why

Choosing a username is a blank box that stops people before they can book. Ready-made, DevOps/cloud-flavoured names
make it one tap and keep names clean and on-theme for the community.

## Decisions (the owner's)

- Underscores only. No hyphens; the character rules do not change.
- Suggestions may use the person's first name ("devops_ram").
- Use nicknames and general words (k8s, kube, helm, pod, yaml, cloud, infra, pipeline, sre, terraform) as part of a
  name. Bare brand names are blocked.
- Usernames are short, following common practice: the limit becomes 3–15 characters (X/Twitter's maximum).

## Design

- **Where:** the "Choose your username" screen and My profile › Username (while a change is allowed).
- **What the person sees:** six chips under the field, up to three using their first name (`ram_on_k8s`,
  `devops_ram`) and the rest random (`calm_pipeline`, `yaml_ninja`), plus **More ideas** for a fresh six. A tap fills
  the field; they can still edit it or type their own, then Save as before.
- **Server-made:** `GET /api/me/username/suggestions` returns `{ suggestions: string[] }`, leaving out names that are
  taken (any case), reserved or brand names, so a picked suggestion does not fail as "taken" (barring a race).
- **First name:** the first word of the full name, accents removed, letters a–z only, at most 8 letters. Fewer than
  2 letters left (for example a name in another script): random suggestions only.
- **Brand block:** a name that, with underscores and trailing digits removed, equals a brand (github, kubernetes, k8s,
  docker, terraform, helm, aws, azure, gcp and others) is refused: "A brand name on its own can't be a username. Add
  your own touch, like k8s_ram." Brands inside a longer name are fine.
- **Length:** 3–15 for every new choice. A name someone already holds that is longer stays valid; it can be saved again
  (including a casing change) but a new long name cannot be chosen.

## Approaches considered

1. **Server-generated, filtered for availability** (chosen): no "taken" surprises; one shared generator used by the
   Worker and the local adapter.
2. Browser-only generator: no new endpoint, but suggestions can be taken and fail on Save.
3. Fully random names only (Docker style): simplest, but the owner wants first-name options.

## Not in scope

Hyphens, other alphabets, profanity lists beyond the reserved and brand lists, suggesting while typing.
