{generatedMd}
# Issue tracker: Jira

The issues of this repository live in Jira, project **{project}**, accessed only through the MCP server
`{mcpServer}`. This file replaces the setup of the external skills: use these rules whenever
a skill talks about the "issue tracker".

## Read

- One issue: {tool:jira_get_issue} with `issue_key` (e.g. `{project}-123`).
- Search: {tool:jira_search} with JQL, always with `project = {project}`.
- Subtasks of an issue: {tool:jira_search} with JQL `parent = <key>`.
- Available transitions: {tool:jira_get_transitions}, before changing the status.
- Link types: {tool:jira_get_link_types}.

## Write

Every write goes through the factory station, which shows the batch and asks for approval first. Never write
directly from an external skill.

| Action | Tool | Note |
|---|---|---|
| Update description or fields | {tool:jira_update_issue} | `fields` is a JSON text, e.g. `{"description": "..."}` |
| Create issue | {tool:jira_create_issue} | `project_key: {project}` |
| Create subtask | {tool:jira_create_issue} | `issue_type: {subtaskType}` and `{"parent": "<parent key>"}` in `additional_fields` |
| Link issues (blocking) | {tool:jira_create_issue_link} | type `Blocks`; check the name with {tool:jira_get_link_types} |
| Comment | {tool:jira_add_comment} | |
| Change the status | {tool:jira_transition_issue} | use the `transition_id` read with {tool:jira_get_transitions} |

## Issue types

{issueTypes}

## Wayfinding operations

How the wayfinder skill (station mapear) is expressed in this Jira. The station only draws the map; it
does not solve tickets, does not start research in a subagent and does not create a branch.

- **The map is the epic itself.** Destination, Notes, Decisions so far, Not yet specified and Out of
  scope go in the epic description ({tool:jira_update_issue}), as `<h2>` sections. Do not create another
  issue for the map nor the `wayfinder:map` label.
- **Decision ticket:** {tool:jira_create_issue} with `issue_type: {decisionType}`, `project_key: {project}`,
  the title with the question, the description with the `<h2>Question</h2>` section and the type label in
  `additional_fields`, e.g. `{"labels": ["wayfinder-grilling"]}` (`wayfinder-research`,
  `wayfinder-prototype`, `wayfinder-grilling`, `wayfinder-task`).
- **Linked to the epic:** {tool:jira_create_issue_link} from the ticket to the epic, type `Relates`.
- **Blocking:** {tool:jira_create_issue_link} type `Blocks`, in the second pass, after all the
  tickets have a key. Check the link type names with {tool:jira_get_link_types}.
- **Map tickets and frontier:** {tool:jira_search} with JQL
  `issue in linkedIssues(<epic key>, "relates to") AND statusCategory != Done`; the
  blocked ones appear in the `is blocked by` links of each one.

## Factory states

The real status of each factory state. When an external skill talks about a label or state (e.g.
"ready-for-agent"), use the status of the `ready` state.

| Factory state | Status in Jira |
|---|---|
{states}

## Text format

Descriptions and comments are written in the restricted HTML of the station batch, never in wiki markup or
in Markdown: the factory converts the batch for Jira in code, and the hook checks the write against
that conversion. Accepted tags: {tags}; attributes only
`href` (http or https) in `<a>` and `class="language-<name>"` in the `<code>` inside `<pre>`.

| For | Write |
|---|---|
| Heading | `<h2>Heading</h2>` |
| Bold, italic | `<strong>bold</strong>`, `<em>italic</em>` |
| Inline code | `<code>code</code>` |
| Code block | `<pre><code class="language-ts">...</code></pre>` |
| List | `<ul><li>item</li></ul>`; numbered: `<ol>` |
| Link | `<a href="https://address">text</a>` |
| Table | `<table>` with a row of `<th>` and the rows of `<td>` |

When Jira cannot record a markup without changing the text, the write stays pending with the
reason. The factory stamp closes each recorded text; it is added in the confirmation, do not write it.
