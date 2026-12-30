import type { Notification } from '@fieldwatch/shared';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { NotificationList } from './NotificationBell';

const n = (o: Partial<Notification>): Notification => ({
  id: 'n1',
  kind: 'assigned',
  body: 'Omar Farouk assigned you OBS-7: Unsecured gas cylinders',
  observationId: 'o7',
  actor: { id: 'omar', name: 'Omar Farouk' },
  readAt: null,
  createdAt: new Date().toISOString(),
  ...o,
});

describe('NotificationList', () => {
  it('shows unread items and opens the one clicked', async () => {
    const onOpen = vi.fn();
    render(<NotificationList items={[n({}), n({ id: 'n2', kind: 'mentioned', body: 'Lina mentioned you on OBS-9', readAt: new Date().toISOString() })]} onOpen={onOpen} onMarkAll={() => undefined} />);
    expect(screen.getAllByLabelText('Unread')).toHaveLength(1);
    await userEvent.click(screen.getByText('Lina mentioned you on OBS-9'));
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: 'n2' }));
  });

  it('offers mark-all only when something is unread', async () => {
    const onMarkAll = vi.fn();
    const { rerender } = render(<NotificationList items={[n({})]} onOpen={() => undefined} onMarkAll={onMarkAll} />);
    await userEvent.click(screen.getByRole('button', { name: 'Mark all read' }));
    expect(onMarkAll).toHaveBeenCalled();
    rerender(<NotificationList items={[n({ readAt: new Date().toISOString() })]} onOpen={() => undefined} onMarkAll={onMarkAll} />);
    expect(screen.queryByRole('button', { name: 'Mark all read' })).not.toBeInTheDocument();
  });

  it('has a friendly empty state', () => {
    render(<NotificationList items={[]} onOpen={() => undefined} onMarkAll={() => undefined} />);
    expect(screen.getByText(/all caught up/i)).toBeInTheDocument();
  });
});
