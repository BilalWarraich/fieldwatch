import type { Observation } from '@fieldwatch/shared';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { ObservationCard, TransitionButtons } from './ObservationCard';
import { relativeDay } from './ui';

const obs = (o: Partial<Observation> = {}): Observation => ({
  id: 'o1',
  number: 7,
  ref: 'OBS-7',
  title: 'Unsecured gas cylinders',
  description: '',
  category: 'unsafe_condition',
  severity: 'high',
  status: 'open',
  site: { id: 's1', name: 'Batch Plant', code: 'BP' },
  reportedBy: { id: 'reporter', name: 'Lina' },
  assignee: null,
  dueAt: new Date(Date.now() + 3 * 86_400_000).toISOString(),
  resolvedAt: null,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  version: 1,
  commentCount: 2,
  ...o,
});

describe('TransitionButtons', () => {
  it('offers managers the next steps', async () => {
    const onMove = vi.fn();
    render(<TransitionButtons actor={{ userId: 'boss', role: 'admin' }} observation={obs({ status: 'resolved' })} onMove={onMove} />);
    expect(screen.getByRole('button', { name: 'Verify and close' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Send back for rework' }));
    expect(onMove).toHaveBeenCalledWith('in_progress');
  });

  it('lets an assignee resolve but not close', () => {
    render(<TransitionButtons actor={{ userId: 'me', role: 'inspector' }} observation={obs({ status: 'in_progress', assignee: { id: 'me', name: 'Me' } })} onMove={() => undefined} />);
    expect(screen.getByRole('button', { name: 'Mark resolved' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /close/i })).not.toBeInTheDocument();
  });

  it('shows viewers no actions', () => {
    render(<TransitionButtons actor={{ userId: 'v', role: 'viewer' }} observation={obs()} onMove={() => undefined} />);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.getByText(/no workflow actions/i)).toBeInTheDocument();
  });
});

describe('ObservationCard', () => {
  it('flags overdue work', () => {
    render(
      <MemoryRouter>
        <ObservationCard observation={obs({ dueAt: new Date(Date.now() - 2 * 86_400_000).toISOString() })} />
      </MemoryRouter>,
    );
    expect(screen.getByText(/overdue/i)).toBeInTheDocument();
    expect(screen.getByText('OBS-7 · BP')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Unsecured gas cylinders' })).toHaveAttribute('href', '/observations/o1');
  });

  it('does not nag about due dates once resolved', () => {
    render(
      <MemoryRouter>
        <ObservationCard observation={obs({ status: 'resolved', dueAt: new Date(Date.now() - 86_400_000).toISOString() })} />
      </MemoryRouter>,
    );
    expect(screen.queryByText(/overdue/i)).not.toBeInTheDocument();
  });
});

describe('relativeDay', () => {
  const now = new Date(2026, 5, 10, 12);
  it.each([
    [new Date(2026, 5, 10, 18), 'today'],
    [new Date(2026, 5, 11, 9), 'tomorrow'],
    [new Date(2026, 5, 8, 9), '2 days ago'],
    [new Date(2026, 5, 15, 9), 'in 5 days'],
  ])('formats %s', (d, label) => {
    expect(relativeDay(d.toISOString(), now)).toBe(label);
  });
});
