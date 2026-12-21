{generatedMd}
# Issue tracker: GitHub Issues

The issues of this repository live in GitHub, repository **{repository}**, accessed only through the MCP
server `{mcpServer}`. Inside the factory an issue is `{project}-<number>` (`{project}-123` is issue
#123); the tools take `owner`, `repo` and `issue_number`. This file replaces the setup of the
external skills: use these rules whenever a skill talks about the "issue tracker".

The server runs with the `issues_granular` and `issue_dependencies` features on, so each write has
its own tool.

## Read

- One issue: {tool:issue_read} with `method: get` and `issue_number`.
- Comments, sub-issues, labels: {tool:issue_read} with `method: get_comments`, `get_sub_issues` or `get_labels`.
- Search: {tool:search_issues} with `owner` and `repo` of {repository}.

## Write

Every write goes through the factory station, which shows the batch and asks for approval first. Never write
directly from an external skill.

| Action | Tool | Note |
|---|---|---|
| Update the description | {tool:update_issue_body} | replaces the whole body; the title does not change |
| Create issue | {tool:create_issue} | title and body only: GitHub takes no labels on creation, and the batch's type is not set (the call says so) |
| Create sub-issue | {tool:create_issue} | with `parent_issue_number`: `create_subtask`, or `create_issue` with `parent` in the batch |
| Blocking | {tool:issue_dependency_write} | `method: add`, `type: blocking`: `issue_number` blocks `related_issue_number` |
| Comment | {tool:add_issue_comment} | |
| Change the status | {tool:update_issue_labels} | the status is a label: read the labels first and send the whole list |

## Issue types

The type is the issue type or a label with the name below.

{issueTypes}

## Wayfinding operations

How the wayfinder skill (station map) is expressed in GitHub. The station only draws the map.

- **The map is the epic itself:** its description ({tool:update_issue_body}), with `<h2>` sections.
- **Decision ticket:** in the batch, `create_issue` with `parent="<epic key>"`, so the decision is a
  sub-issue of the epic and needs no `Relates` link (GitHub has none); the kind goes at the start of
  the title, e.g. `[grilling] <question>`.
- **Blocking:** {tool:issue_dependency_write}, in the second pass, after all the tickets have a number.
- **Map tickets and frontier:** {tool:issue_read} with `method: get_sub_issues` on the epic.

## Factory states

The label of each factory state. An issue has one of them at a time.

| Factory state | Label |
|---|---|
{states}

## Text format

Descriptions and comments are written in the restricted HTML of the station batch, never in Markdown: the
factory converts the batch to GitHub Markdown in code, and the hook checks the write against that
conversion. Accepted tags: {tags}; attributes only `href` (http or https) in `<a>` and
`class="language-<name>"` in the `<code>` inside `<pre>`.

When GitHub cannot record a write as approved (a line break in a table cell, a comment in a transition),
the write stays pending with the reason. The factory stamp closes each recorded text; it is added in the
confirmation, do not write it.
