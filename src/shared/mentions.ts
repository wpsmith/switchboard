// The composer's typeaheads (spec: composer typeahead): agents for `@`, skills and slash commands for `/`.

/** Where a name comes from: ~/.claude, the session's project .claude, or an enabled plugin. */
export type MentionSource = 'user' | 'project' | 'plugin';

export interface Mention {
  /** 'agent' is offered after `@`; 'skill' and 'command' after `/`. */
  kind: 'agent' | 'skill' | 'command';
  /** What's typed: `code-reviewer`, or a plugin's `superpowers:brainstorming`. */
  name: string;
  source: MentionSource;
  /** The plugin's name, for a plugin one. */
  plugin?: string;
  /** The first line of its frontmatter description, cut to a line's worth; '' when it has none. */
  description: string;
}
