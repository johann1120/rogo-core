export const TOOLS_WITHOUT_ROUTE: readonly {
  readonly reason: string;
  readonly tools: readonly string[];
}[] = [
  {
    reason: 'A plan is written, checked and filed from a session; no page does it.',
    tools: ['plan_amend', 'plan_context', 'plan_file', 'plan_grid_check', 'plan_history'],
  },
  {
    reason: 'A question put to a repository’s code; no page asks one.',
    tools: ['repository_ask', 'repository_answer', 'repository_cancel'],
  },
  {
    reason: 'A customer’s ticket boards are connected and run from a session.',
    tools: [
      'ticket_board_connect',
      'ticket_board_discover',
      'ticket_board_map',
      'ticket_board_preview',
      'ticket_board_run',
      'ticket_board_show',
    ],
  },
  {
    reason: 'The editor bridge puts several reads into one fixed answer.',
    tools: [
      'answer_cr_changes',
      'answer_cr_errors',
      'answer_cr_now',
      'answer_cr_reviews',
      'answer_cr_timing',
      'answer_env',
      'answer_waiting',
      'deployed',
    ],
  },
  {
    reason: 'Reads a run’s records and logs, for finding what went wrong in it.',
    tools: [
      'cr_checks',
      'cr_hotfix',
      'cr_logs',
      'cr_record',
      'cr_remote',
      'cr_timing',
      'cr_transcript',
      'cr_wait',
      'cr_why',
      'intake_logs',
      'intake_transcript',
      'run_audit',
      'run_costs',
      'runs_recent',
      'recent_signals',
      'recent_work_signals',
    ],
  },
  {
    reason: 'Repairs a run, or tells it something, where no page has a button.',
    tools: [
      'cr_files_refresh',
      'cr_run_check',
      'cr_try_submit',
      'intake_restart',
      'note_to_run',
      'recover_cr',
      'retry_step',
    ],
  },
  {
    reason: 'One outcome of a page’s form: the route is listed with the form’s other tool.',
    tools: ['approve', 'reject', 'mark_done', 'start_ready_draft', 'withdraw_request'],
  },
  {
    reason: 'A question about work items or assignments that a page answers by showing its list.',
    tools: [
      'assignments_global',
      'bench_compare',
      'ready_to_close',
      'retro_findings',
      'site_list',
      'site_people',
      'stale_work',
      'whats_blocked',
      'work_item_read',
      'work_items_list',
    ],
  },
  {
    reason: 'What to improve next, read across many runs.',
    tools: ['improvements_history', 'improvements_read', 'improvements_suggest'],
  },
  {
    reason: 'Copies a work item, or proposes one for a person to accept.',
    tools: ['work_item_duplicate', 'work_item_propose'],
  },
];
