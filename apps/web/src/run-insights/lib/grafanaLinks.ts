// Grafana Explore links for one correlation id: the logs of a run, from Loki,
// over the last six hours. The Dashboard's quiet step offers one (6a, "Where
// each action goes"); the Grafana base URL is the web's (`env.grafanaUrl`), so
// the api sends only the id.

export function grafanaLogsHref(grafanaUrl: string, correlationId: string): string {
  const panes = {
    rogo: {
      datasource: 'loki',
      queries: [
        {
          refId: 'A',
          datasource: { type: 'loki', uid: 'loki' },
          editorMode: 'code',
          queryType: 'range',
          expr: `{stack="rogo",correlationId="${correlationId}"}`,
        },
      ],
      range: { from: 'now-6h', to: 'now' },
    },
  };
  return `${grafanaUrl.replace(/\/$/, '')}/explore?schemaVersion=1&orgId=1&panes=${encodeURIComponent(
    JSON.stringify(panes),
  )}`;
}
