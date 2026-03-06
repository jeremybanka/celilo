---
name: what-would-peter-say
description: Apply psbanka's Python engineering standards when writing or reviewing
  code. Use when generating Python code, reviewing existing Python code, or preparing
  code for PR submission.
---

# psbanka Engineering Standards

These standards are extracted from psbanka's code reviews and refactoring work
in the fastly/ai-assistant-api repository (265 review comments, 47 code patterns
across 79 PRs). They represent general Python engineering principles, not
repo-specific rules.

## How to Use This Skill

**When generating code:** Follow all rules below as constraints. Write code that
would pass psbanka's review without change requests.

**When reviewing code:** Check each rule. Flag violations with the rule number
and a concrete suggestion for how to fix it. Format as:

> **[Rule N.M]**: [description of violation]. Fix: [concrete suggestion].

For a quick-reference checklist, see [references/review-checklist.md](references/review-checklist.md).

---

## Standards by Category

### 1. Documentation & Comments

**Philosophy**: Code should be self-documenting. Comments that restate what the
code does are noise. If code needs a comment to be understood, rewrite the code.

**Rules**:

- **Rule 1.1**: Remove comments that restate what the code already says. Prefer
  renaming functions, extracting well-named helpers, or using type signatures
  to communicate intent.
  - *Evidence*: PRs #46, #56, #71, #85, #111
  - *Example*:
    ```python
    # Before (what psbanka would flag)
    # Get the user's session from the database
    session = await session_service.get_session(user_id)
    
    # After (what psbanka expects)
    session = await session_service.get_session(user_id)
    ```

- **Rule 1.2**: Clean up TODO/FIXME markers before merging. Do not commit
  in-progress notes to the main branch. If work remains, create a ticket
  and reference it instead.
  - *Evidence*: PRs #85, #108

- **Rule 1.3**: Keep documentation short and maintainable. Verbose docs that
  drift out of date are worse than no docs. If you cannot commit to maintaining
  a doc, do not write it.
  - *Evidence*: PR #85 ("we have quite a lot of documentation in this
    repository that is poorly-maintained... Perhaps just less of it?")

- **Rule 1.4**: Schema metadata belongs in the type system (e.g., `Annotated`
  with `WithJsonSchema`), not in string-based Field descriptions that duplicate
  what the types already express.
  - *Evidence*: PR #31
  - *Example*:
    ```python
    # Before
    agent_image_uri: str = Field(
        ..., description="Docker image URI", example="us-east1-docker...:latest"
    )
    
    # After
    agent_image_uri: Annotated[
        str,
        Field(),
        WithJsonSchema({"description": "Docker image URI", "example": "us-east1-docker...:latest"}),
    ]
    ```

- **Rule 1.5**: Workaround or limitation comments ("here be dragons") should
  include the author's name and date (e.g., `# @psbanka - Feb 2026: ...`) so
  future developers know who to ask and whether the constraint may be resolved.
  - *Evidence*: PR #121

### 2. Code Organization

**Philosophy**: Modules should be focused and loosely coupled. Dead code is an
active liability. Import only what you use.

**Rules**:

- **Rule 2.1**: Import only what you need. Do not import global instances
  (like `settings`) if you only need the class. Remove unused imports
  immediately -- treat them as build-breaking defects.
  - *Evidence*: PRs #28, #58
  - *Example*:
    ```python
    # Before
    from fastly_assist_ai_agents.config.settings import Settings, settings
    
    # After
    from fastly_assist_ai_agents.config.settings import Settings
    ```

- **Rule 2.2**: Do not call private helpers (`_method`) from other modules.
  If external access is needed, expose a public wrapper.
  - *Evidence*: PR #47
  - *Example*:
    ```python
    # Before
    return auth_service._get_mock_auth_info()
    
    # After
    return auth_service.get_mock_auth_info()
    ```

- **Rule 2.3**: Wrap I/O side effects behind dependency-injected callables
  (e.g., FastAPI `Depends`) to improve testability and reduce coupling.
  - *Evidence*: PR #108
  - *Example*:
    ```python
    # Before
    async def submitFeedback(request: Request, feedback: FeedbackRequest):
    
    # After
    async def submitFeedback(
        request: Request,
        feedback: FeedbackRequest,
        feedback_storer: FeedbackStorer = Depends(get_feedback_storer),
    ):
    ```

- **Rule 2.4**: Delete dead code and unused features rather than commenting
  them out. Reduce surface area when features are out of scope.
  - *Evidence*: PRs #56, branch peba/better-chunk-cleanup

- **Rule 2.5**: Promote shared utilities (logging, embeddings, config) into
  a common package rather than duplicating across services.
  - *Evidence*: PR #108

### 3. Type Safety

**Philosophy**: Use the strictest types possible. `dict[str, Any]` is a code
smell. The type system should prevent runtime errors and make code
self-documenting.

**Rules**:

- **Rule 3.1**: Replace `dict[str, Any]` with `TypedDict` or concrete types
  to make data contracts explicit.
  - *Evidence*: PRs #31, #47, #71
  - *Example*:
    ```python
    # Before
    params: dict[str, Any] = {"by": by}
    
    # After
    params: AggregateStatsParams = {"by": by}
    ```

- **Rule 3.2**: Annotate container variables with their element types.
  Unannotated collections hide the contract.
  - *Evidence*: PR #31
  - *Example*:
    ```python
    # Before
    sub_agents_list = [vcl_agent, docs_agent, stats_agent, waf_agent]
    
    # After
    sub_agents_list: List[BaseAgent] = [vcl_agent, docs_agent, stats_agent, waf_agent]
    ```

- **Rule 3.3**: Guard `Optional` values before use. Never pass `Optional[str]`
  into APIs that expect `str` -- check first and return early.
  - *Evidence*: PR #31

- **Rule 3.4**: Avoid `Optional` when a default value exists. If a parameter
  always resolves to a concrete type, represent it as such. **Exception**:
  `None` is correct when it means "this entire section/feature is absent"
  (e.g., an optional config block), as opposed to "this value was not
  provided."
  - *Evidence*: PR #31; backtest PR #137 (legitimate Optional for absent
    config section)
  - *Example*:
    ```python
    # Before
    max_results: Optional[int] = kwargs.get("max_results", 10)
    
    # After
    max_results: int = kwargs.get("max_results", 10)
    ```

- **Rule 3.5**: Use targeted `# type: ignore` only for untyped third-party
  libraries. Document why types are ignored. Never use broad type suppression.
  - *Evidence*: PRs #47, #58

- **Rule 3.6**: Prefer explicit keyword-only parameters over `**kwargs`
  parsing. Make APIs self-documenting.
  - *Evidence*: PR #47
  - *Example*:
    ```python
    # Before
    def search(self, query: str, **kwargs) -> dict[str, Any]:
    
    # After
    def search(
        self, query: str, *, topic_filter: Optional[str] = None, max_results: int = 5, **kwargs: Any
    ) -> OkOutput[DiscoveryEngineReturn] | ErrorOutput:
    ```

- **Rule 3.7**: Type `ContextVar` values explicitly and annotate Pydantic
  validator inputs with their expected types.
  - *Evidence*: PRs #31, #47

- **Rule 3.8**: Any data coming from outside the system's control must use Pydantic
  for validation *and* typing. This includes configuration data, data coming from tooling like
  falco, data coming back from services such as an LLM or a vector search. Any time there
  is a possibility that real data does not comply with the shape that you think it should
  have, Pydantic provides both validation and typing.

### 4. Configuration

**Philosophy**: Configuration should be centralized, schema-validated, and
fail-fast. Scattered `os.environ` calls and silent fallback chains are
technical debt.

**Rules**:

- **Rule 4.1**: Use strict Pydantic v2 models for configuration with
  `strict=True` and `extra="forbid"`. Load from per-environment YAML files
  validated at startup.
  - *Evidence*: PR #108, branch peba/make-config-sane
  - *Example*:
    ```python
    # Before
    @dataclass
    class Config:
        @classmethod
        def from_yaml_and_env(cls, config_profile: str = "default") -> Config:
            project_id = env.get("PROJECT_ID", "")
    
    # After
    class Config(BaseModel):
        model_config = ConfigDict(extra="forbid", arbitrary_types_allowed=True)
    
        @classmethod
        def from_yaml(cls) -> Config:
            config_profile = os.environ.get("ENVIRONMENT")
            config_file = config_dir / f"{config_profile}.yml"
            if not config_file.exists():
                log.error(f"Configuration file {config_file} not found. Aborting.")
                sys.exit(9)
    ```

- **Rule 4.2**: Fail fast on missing required config. Raise with an
  actionable error message rather than silently falling back to alternative
  env vars.
  - *Evidence*: PRs #31, #46, #71

- **Rule 4.3**: Use a single config source of truth with consistent naming
  (`config.section.snake_case`). Do not scatter `os.environ.get()` calls
  across modules.
  - *Evidence*: PR #108
  - *Example*:
    ```python
    # Before
    from fastly_assist_ai_agents.config.settings import settings
    bucket_name = settings.instrumentation.GCS_BUCKET_NAME
    
    # After
    from fastly_assist_ai_agents.common.config import config
    bucket_name = config.instrumentation.gcs_bucket_name
    ```

- **Rule 4.4**: Do not write defensive code for pathological configuration
  scenarios. Trust validated config; guard at the boundary, not everywhere.
  - *Evidence*: PRs #71, #85

### 5. Naming

**Philosophy**: Names should communicate intent without external documentation.
If a function needs a comment, rename the function.

**Rules**:

- **Rule 5.1**: Function names should describe what they do, making comments
  redundant. Prefer `extract_user_info_from_go_app_headers(request)` over
  `get_user(request)` with a comment explaining the source.
  - *Evidence*: PR #71

- **Rule 5.2**: Do not shadow imported names with local wrappers. Keep
  imported names and local wrappers distinct to prevent confusion.
  - *Evidence*: branch peba/PXENG-9158
  - *Example*:
    ```python
    # Before
    from agent import process_query as route_and_process_query
    async def process_query(query: str, ...) -> dict[str, Any]:
    
    # After
    from agent import process_query
    async def format_process_query(query: str, ...) -> dict[str, Any]:
    ```

- **Rule 5.3**: Expand abbreviations in variable names when their meaning
  is not immediately obvious. `commit_timestamp` over `commit_ts`;
  `targeted_env` only if the valid values are documented.
  - *Evidence*: PR #195

### 6. Error Handling

**Philosophy**: Fail loudly and early. Silent failures are worse than crashes.
Every error path should be observable.

**Rules**:

- **Rule 6.1**: Never use `assert` in production code -- it compiles out with
  Python's `-O` flag. Use explicit `if` checks with `raise`.
  - *Evidence*: PR #46
  - *Example*:
    ```python
    # Before
    assert session_id is not None, "Session ID should be set"
    
    # After
    if session_id is None:
        raise ValueError("Session ID should be set by this point")
    ```

- **Rule 6.2**: Validate backend config and required identifiers at
  initialization, not at call time. Fail during startup, not at runtime.
  - *Evidence*: PR #31

- **Rule 6.3**: Silent failures must be observable. If you swallow an
  exception, add a Prometheus error counter or structured log warning.
  - *Evidence*: PR #121 ("Otherwise we could be silently failing to capture
    this data and never know it")

- **Rule 6.4**: Validate external API payloads before indexing into them.
  Treat third-party response shapes as untrusted.
  - *Evidence*: PR #47

- **Rule 6.5**: Default values for authentication and authorization fields
  must be restrictive (deny-by-default). Use `None` or an explicit
  `"unauthenticated"` marker, never a permissive role like `"user"`.
  - *Evidence*: PR #71 (psbanka questioned `"user"` as fallback role)
  - *Example*:
    ```python
    # Before
    role: str = headers.get("X-User-Role", "user")
    
    # After
    role: str | None = headers.get("X-User-Role")
    if role is None:
        raise AuthenticationError("Missing role header")
    ```

### 7. Testing

**Philosophy**: Tests should validate real behavior and run in CI. Stale
tests are worse than no tests.

**Rules**:

- **Rule 7.1**: Classify tests accurately. If you mock external calls,
  it is a unit test, not an integration test.
  - *Evidence*: PRs #46, #119

- **Rule 7.2**: Guard `Optional` values in tests with `self.fail()` before
  dereferencing to satisfy type checkers and provide clear failure messages.
  - *Evidence*: PR #29
  - *Example*:
    ```python
    # Before
    retrieved = await self.service.get_session(session_id)
    self.assertIsNotNone(retrieved)
    self.assertEqual(retrieved.state.get("test"), "value")
    
    # After
    retrieved = await self.service.get_session(session_id)
    if retrieved is None:
        self.fail("Session should still exist")
    self.assertEqual(retrieved.state.get("test"), "value")
    ```

- **Rule 7.3**: Validate or remove stale tests. If tests are not running
  in CI, either fix them or delete them -- they provide false confidence.
  - *Evidence*: PR #108

### 8. Formatting & Linting

**Philosophy**: Let tools enforce formatting. Treat unused imports and linting
violations as build-breaking defects.

**Rules**:

- **Rule 8.1**: Use ruff for formatting and linting. Keep imports
  deterministic: stdlib first, then third-party, then local.
  - *Evidence*: PRs #28, #29

- **Rule 8.2**: Do not use f-strings without interpolation. Use plain
  string literals when there is nothing to format.
  - *Evidence*: PR #28
  - *Example*:
    ```python
    # Before
    print(f"Successfully obtained identity token")
    
    # After
    print("Successfully obtained identity token")
    ```

- **Rule 8.3**: Do not bind exception variables you do not use. Keep
  except clauses minimal.
  - *Evidence*: PR #28
  - *Example*:
    ```python
    # Before
    except Exception as e:
        await self._cleanup()
        raise
    
    # After
    except Exception:
        await self._cleanup()
        raise
    ```

- **Rule 8.4**: Prefer modern Python idioms. Use `from __future__ import
  annotations` instead of `TYPE_CHECKING` blocks for forward references.
  Prefer `getattr(obj, attr, default)` over `hasattr`/`getattr` chains.
  - *Evidence*: PR #121
  - *Example*:
    ```python
    # Before
    from __future__ import annotations
    from typing import TYPE_CHECKING
    if TYPE_CHECKING:
        from mymodule import MyType
    
    # After
    from __future__ import annotations
    from mymodule import MyType
    
    # Before
    model = getattr(llm_request, "model") if hasattr(llm_request, "model") else "unknown"
    
    # After
    model = getattr(llm_request, "model", "unknown")
    ```

### 9. Git Workflow & PRs

**Philosophy**: PRs are reviewable units of work. Each PR should do one thing
well. Resolve review feedback before merging.

**Rules**:

- **Rule 9.1**: PRs should match their stated purpose. Unexpected or
  unrelated changes should go in separate PRs.
  - *Evidence*: PRs #56, #119

- **Rule 9.2**: Resolve all review comments before merging. Do not merge
  with open threads and fix later -- knowledge gets lost.
  - *Evidence*: PR #46

- **Rule 9.3**: Do not keep commented-out code or `|| echo` error-swallowing
  patterns in CI scripts. If a step can fail, it should fail loudly.
  - *Evidence*: PR #195

  ### 10. Functions

**Philosophy**: Functions must be intuitively understandable, easily typeable, and easily testable. They must expose clean public APIs with full and complete typing that are easy to understand without opening the module they are exported from.

Every function must have a single obvious reason to change. If a function would
need modification for multiple independent concerns (e.g., validation rules,
execution strategy, external integrations, or response formatting), it is
incorrectly composed and must be split.

**Rules**:

- **Rule 10.1**: Don’t mix *Policy*, *Planning*, *Execution*, and *Presentation* in the same function.

  Mental model:
  - Policy decides *if* we can run.
  - Planning decides *how* we run.
  - Execution performs the work.
  - Presentation explains the result.

  A function must belong to **exactly one** of these categories:

  1) **Policy** — validation and normalization
     - validate inputs, clamp bounds, normalize strings
     - resolve defaults or reject invalid requests

  2) **Planning** — deciding *what strategy to use*
     - choose execution modes or branches (e.g., hybrid vs structured)
     - compute derived parameters (query plans, thresholds, prefilter sizes)

  3) **Execution** — performing side effects or external work
     - database queries, vector search, network calls, filesystem writes
     - delegation to other tools or services

  4) **Presentation** — shaping results for output
     - formatting responses, pagination metadata, serialization
     - mapping internal models to response models

  If a function requires multiple categories, split the logic into helpers so
  each function remains single-category and independently testable.

  Rationale:
  AI-generated code frequently collapses these responsibilities into one large
  async function, which makes behavior hard to reason about and brittle to change.

  Enforcement heuristics:

  - If a function contains BOTH:
      (a) a decision tree that selects an execution strategy
      AND
      (b) any external call (DB / network / filesystem),
    it is mixing Planning and Execution and should be split.

  - If a function performs validation AND builds the final response payload,
    it is mixing Policy and Presentation.

  - If a function could be unit-tested only with mocks for external systems,
    it likely contains Execution logic and should not also contain Planning.

- **Rule 10.2**: Avoid "parameter creep": prefer a single Options/Request object over long argument lists.

  This rule applies primarily to **public functions and tool/service entrypoints**.
  Small private helpers may exceed these limits when clarity is not reduced.

  A function MUST NOT expose a long list of independent parameters.
  If a function needs more than:
  - **4 required/positional** parameters, OR
  - **6 total** parameters (required + optional),
  then replace the signature with a single, typed Options/Request object.

  The Options/Request object MUST:
  - group related settings (filters, pagination, sorting, time window)
  - have explicit defaults
  - make "advanced" behaviors discoverable without adding more parameters

  Type choice:
  - Use a **dataclass / TypedDict / Protocol** for *internal-only* options.
  - Use **Pydantic** when the options cross a boundary (tool entrypoint, HTTP,
    CLI, config, DB/LLM/tool outputs) or when you need coercion + validation.

  Rationale:
  Long parameter lists turn functions into mini-languages. They are hard to call
  correctly, hard to evolve, and invite "just add one more flag" growth—especially
  with AI code assistants.

  Benefits:
  - stable call sites (fewer breaking changes)
  - easier testing (construct one object and vary fields)
  - fewer hidden interactions between unrelated parameters

- **Rule 10.3**: Public functions must not expose internal control flags.
  A function that is part of a public API surface (tool entrypoint, service method,
  library API, or anything callable by other modules) MUST NOT accept parameters
  whose primary purpose is to alter internal execution mechanics rather than express
  business intent.

  Public API surface includes:
  - exported functions
  - tool entrypoints
  - service-layer methods
  - anything imported across modules/packages

  Disallowed examples (conceptual):
  - recursion guards (`_internal_call`, `prevent_recursion`)
  - bypasses (`skip_delegation`, `bypass_cache`, `disable_validation`)
  - "trust me" modes (`unsafe`, `no_auth`, `force`)
  - test hooks (`use_fake_backend`, `mock_mode`)

  Allowed:
  - parameters that express user/business intent (filters, pagination, sorting, scope)
  - explicit policy choices that are part of the contract (e.g., `dry_run=True`
    in a CLI where it’s a documented feature)

  What to do instead:
  - Move internal flags to a **private helper** (`_execute(...)`) not imported elsewhere
  - Split into **planner/executor**: public API returns a `Plan`; executor consumes it
  - Use a **context object** (internal-only) that cannot be constructed at call sites
    outside the module/package

  Enforcement heuristic:
  - If a parameter name starts with `_` or contains words like `skip`, `bypass`,
    `disable`, `unsafe`, `force`, `internal`, treat it as a likely violation and
    require justification or refactoring.

- **Rule 10.4**: Separate *planning* from *execution* when behavior has multiple paths.

  This rule is a specialization of Rule 10.1: planning and execution must not
  live in the same function when multiple strategies exist.

  If a function must choose between multiple execution paths (a "strategy"),
  the decision logic MUST be extracted into a **planner** (pure function or class)
  that produces an explicit `Plan`. The executor then performs the plan.

  Examples of "multiple execution paths":
  - selecting between algorithms (fast vs accurate, cached vs fresh)
  - choosing a backend (database A vs database B, local vs remote)
  - applying fallbacks (try X, then Y if X fails/returns empty)
  - deciding whether to split work (batching, chunking, pagination strategies)
  - conditional enrichment (fetch extra data only when requested)

  Required shape:
  - `plan = Planner.plan(request)` MUST be pure (no DB/network/filesystem calls)
  - `execute(plan)` performs side effects (DB/network/filesystem calls)
  - the `Plan` must make the chosen path explicit (e.g., `strategy="cached"`)

  Rationale:
  When planning and execution are interleaved, changes to parameters often
  introduce surprising behavior changes and make the function hard to test.
  A planner makes the "state machine" explicit and testable without mocks.

- **Rule 10.5**: Tool entrypoints must be "thin adapters".
  Any function exposed as a Tool MUST:
  - accept a typed Request model
  - call exactly ONE orchestrator/service
  - return a typed Response model

  Tool functions must not contain:
  - query planning
  - fallback logic
  - delegation decisions
  - direct database queries

  Enforcement heuristic:
  - If a tool function contains `if/elif` branching based on request parameters,
    it is likely violating this rule.

- **Rule 10.6**: Functions must return typed domain objects, not ad-hoc dictionaries.

  Any public function or service-layer function MUST return a typed model
  (dataclass, Pydantic model, Protocol, or NamedTuple). Raw `dict` responses
  are not allowed unless they are immediately converted into a typed object.

  Rationale:
  AI-generated code frequently builds responses incrementally using mutable
  dictionaries. This makes return shapes implicit, hard to evolve, and difficult
  to type-check. Typed return models make contracts explicit and allow static
  analysis to enforce correctness.

  Allowed:
  - `return SupportTicketsResponse(...)`
  - `return ResultModel.from_rows(rows)`

  Not allowed:
  - building a `result: dict[str, Any]` across many branches
  - conditionally adding keys that are not part of a defined type

  Enforcement heuristics:
  - If a function constructs `dict[str, Any]` over multiple lines, require
    a typed response model.
  - If callers must inspect keys dynamically (`if "artifact" in result:`),
    the return type is likely insufficiently structured.
