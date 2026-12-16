// @vitest-environment jsdom
// Phase 10 — the banner names the gate by its authored label (the producer's
// display name when it has none) and lists the rejections verbatim; only a
// gate that PASSED on exhaustion gets one, and only its latest.

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { gateExhaustion, gateStep, snapshot } from '../../../shared/lib/__fixtures__/snapshot';

import { GateExhaustedBanner, gateLabelFor, passedGateExhaustions } from './GateExhaustedBanner';

describe('passedGateExhaustions', () => {
  it('keeps the latest passed exhaustion per producer and drops parks', () => {
    const s = snapshot({
      gateExhaustions: [
        gateExhaustion({ producer: 'design', occurredAt: '2026-01-01T00:01:00Z' }),
        gateExhaustion({ producer: 'release_planner', passed: false }),
        gateExhaustion({
          producer: 'design',
          occurredAt: '2026-01-01T00:09:00Z',
          accumulated: ['[cycle 3][design_review] later'],
        }),
      ],
    });
    const passed = passedGateExhaustions(s);
    expect(passed).toHaveLength(1);
    expect(passed[0]?.accumulated).toEqual(['[cycle 3][design_review] later']);
  });
});

const developerGate = (label: string) =>
  gateStep({ config: { ...gateStep().config, producerActivityType: 'developer', label } });

describe('gateLabelFor', () => {
  it('prefers the gate label from the CR definition, then the phase definition', () => {
    const s = snapshot({
      workflowDefinition: {
        ...snapshot().workflowDefinition,
        steps: [gateStep({ config: { ...gateStep().config, label: 'Design gate' } })],
      },
      phaseWorkflowDefinition: {
        ...snapshot().phaseWorkflowDefinition,
        steps: [
          gateStep({
            id: 'phase-gate',
            config: {
              ...gateStep().config,
              producerActivityType: 'developer',
              label: 'Code gate',
            },
          }),
        ],
      },
    });
    expect(gateLabelFor(s, 'design')).toBe('Design gate');
    expect(gateLabelFor(s, 'developer')).toBe('Code gate');
  });

  it('looks in the phase definition first for a phase’s gate — one producer can own a gate at both levels', () => {
    const s = snapshot({
      workflowDefinition: {
        ...snapshot().workflowDefinition,
        steps: [developerGate('Final review (merge gate)')],
      },
      phaseWorkflowDefinition: {
        ...snapshot().phaseWorkflowDefinition,
        steps: [developerGate('Code review')],
      },
    });
    expect(gateLabelFor(s, 'developer')).toBe('Final review (merge gate)');
    expect(gateLabelFor(s, 'developer', null)).toBe('Final review (merge gate)');
    expect(gateLabelFor(s, 'developer', 'phase-4')).toBe('Code review');
  });

  it('falls back to the producer display name, then the humanized slug', () => {
    const s = snapshot({
      workflowDefinition: { ...snapshot().workflowDefinition, steps: [gateStep()] },
      activities: [{ activityType: 'design', displayName: 'Solution Design' }],
    });
    expect(gateLabelFor(s, 'design')).toBe('Solution Design');
    expect(gateLabelFor(s, 'release_planner')).toBe('release planner');
  });
});

describe('GateExhaustedBanner', () => {
  afterEach(cleanup);

  it('renders the sentence and every comment verbatim', () => {
    render(
      <GateExhaustedBanner
        snapshot={snapshot({ activities: [{ activityType: 'design', displayName: 'Design' }] })}
        exhaustion={gateExhaustion({
          accumulated: ['[cycle 1][design_review] a', '[cycle 2][design_review] b'],
        })}
      />,
    );
    const banner = screen.getByTestId('gate-exhausted-banner');
    expect(banner.textContent).toContain(
      'Design did not approve — proceeding under minimal-depth policy',
    );
    // Each `Facts` row is a hidden `·` marker plus the comment itself.
    const items = banner.querySelectorAll('li');
    const texts = [...items].map((li) => li.querySelector('span:not([aria-hidden])')?.textContent);
    expect(texts).toEqual(['[cycle 1][design_review] a', '[cycle 2][design_review] b']);
  });
});
