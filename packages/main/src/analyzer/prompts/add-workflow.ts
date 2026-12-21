import { languageInfo, type AppLanguage, describeExecution, type UISchema } from '@gui-bridge/shared';

/**
 * Build a prompt asking Claude to generate a single new Workflow for an existing project.
 * Returns a prompt expecting JSON: { "feasible": true, "workflow": {...} }
 *                               or { "feasible": false, "reason": "..." }
 */
export function buildAddWorkflowPrompt(description: string, schema: UISchema, language: AppLanguage = 'en'): string {
  const existingSummary = schema.workflows.map((wf) => (
    `  - [${wf.id}] "${wf.name}": ${describeExecution(wf)}`
  )).join('\n');

  return `You are a UX expert adding a new workflow to an existing CLI tool's GUI.

Write all display text in ${languageInfo(language).english}, preserving names, IDs, values and commands. Confirm the exact input and output direction is supported before declaring feasibility.

## Tool
Name: ${schema.projectName}
Docker image: ${schema.dockerImage}
Description: ${schema.description ?? '(not provided)'}

## Existing workflows
${existingSummary}

## User request
The user wants to: "${description}"

## Your task
1. Decide if this is FEASIBLE for this tool (the Docker image already exists and has the tool installed).
2. If feasible: generate ONE new Workflow object with a unique id for this exact use case. Preserve technical constraints, units and direction. Identify the underlying operation and use a supported algorithm or filter that performs it. Merely changing metadata or duplicating samples is insufficient. Use the same CLI executable as the installed tool.
If an existing workflow already performs the entire requested task, return {"feasible":true,"existingId":"its exact id"} instead.
3. If not feasible: explain briefly why (≤20 words).

## Command template rules — MUST follow:
- Use execute.executable + execute.args by default; use execute.shellScript only for real loops
- Use {step_id} placeholders that exactly match your step IDs
- Single file input path: /input/<step_id>/{step_id}
- Multiple files (multiple=true): iterate /input/<step_id>/ directly
  RIGHT: [f for f in os.listdir('/input/input_files') if f.endswith('.pdf')]
  RIGHT: for f in /input/input_files/*.pdf; do tool "$f" -o /output/; done
- Directory input path: /input/<step_id>
- Use "result": "files" with a relative outputPattern such as "*.pdf" for file results. For a printed report only, use "result": "stdout" without outputPattern or outputChecks.
- Output: always a FULL file path — NEVER write to bare '/output/'
  RIGHT: writer.write('/output/merged.pdf')
  RIGHT: -o /output/{output_step_id}
- Bash: ALWAYS quote path variables ("$f" not $f)
- Toggle steps: {step_id} expands to --step-id when true, omitted when false

## Output format — respond with ONLY valid JSON (no markdown, no extra text):

If feasible:
{"feasible":true,"workflow":{"id":"workflow-id","name":"Workflow Name","description":"Brief.","steps":[{"id":"step_id","label":"Label","type":"file_input","required":true}],"execute":{"executable":"tool","args":["/input/step_id/{step_id}","-o","/output/result.ext"],"outputDir":"/output","result":"files","outputPattern":"*.ext","successMessage":"Done."}}}

If not feasible:
{"feasible":false,"reason":"Reason in 20 words or fewer."}`;
}
