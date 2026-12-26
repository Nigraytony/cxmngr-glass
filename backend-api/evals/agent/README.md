# Agent evaluation

Realistic requests with checks on the outcome, for two questions: which model should a project use, and did a change make the Agent better or worse?

Each request runs in its own made-up project in a throwaway database on this computer (MongoDB must be running locally). It goes through the same code as the app. Afterwards the project's records are checked, so a model is scored on what it did, not on what it says it did.

**It makes real, billed requests to the provider.** `--budget` (default 5 dollars at list price) stops new requests once that much is used; requests already running still finish.

## Run it

From `backend-api`, enter a key for this terminal only (nothing is shown or saved):

```bash
read -rs "GEMINI_API_KEY?Gemini key: " && export GEMINI_API_KEY
```

The others are `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` and `OPENROUTER_API_KEY`. Then:

```bash
npm run eval:agent -- --model gemini --case care
```

| Option | |
|---|---|
| `--model provider[:model]` | Repeat it to compare, e.g. `--model claude --model openai:gpt-6.3-astra`. Without a model, the provider's default is used. |
| `--case id` or area | `equipment`, `template`, `job`, `care`, or one request. Default: all. |
| `--repeat n` | Models vary from run to run; use 3 or more before drawing conclusions. |
| `--baseline file.json` | List requests that passed in an earlier result and now fail. |
| `--budget dollars` | Default 5. |
| `--parallel n` | Requests at the same time, default 3. Lower it if the provider rate-limits. |
| `--list` | Show the requests without running anything. |

Results go to `results/` (not committed): a `.md` report and a `.json` with every reply and step.

## Add a request

Add it to `cases.js`, and a correct solution to `tests/agent_evals.test.js`. That test runs without a provider: it proves each request can be passed, and that doing nothing (or doing too much) fails. When a user reports a problem, turning it into a request here keeps it fixed. Leave out names of clients, people and sites.
