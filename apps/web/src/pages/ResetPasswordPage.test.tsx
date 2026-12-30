import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ResetPasswordPage } from './AuthPages';

function LoginStub() {
  const state = useLocation().state as { passwordChanged?: boolean } | null;
  return <p>{state?.passwordChanged ? 'login: password changed' : 'login'}</p>;
}

const renderAt = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/reset-password/:token" element={<ResetPasswordPage />} />
        <Route path="/login" element={<LoginStub />} />
      </Routes>
    </MemoryRouter>,
  );

afterEach(() => vi.restoreAllMocks());

describe('ResetPasswordPage', () => {
  it("won't submit until both passwords match", async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    renderAt('/reset-password/abcdefghijklmnopqrstuvwxyz');
    await userEvent.type(screen.getByLabelText(/^New password/), 'a-long-new-password');
    await userEvent.type(screen.getByLabelText('Repeat new password'), 'a-long-new-passwore');
    expect(screen.getByText("Passwords don't match")).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Set new password' })).toBeDisabled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends the token from the link and returns to sign-in', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));
    renderAt('/reset-password/abcdefghijklmnopqrstuvwxyz');
    await userEvent.type(screen.getByLabelText(/^New password/), 'a-long-new-password');
    await userEvent.type(screen.getByLabelText('Repeat new password'), 'a-long-new-password');
    await userEvent.click(screen.getByRole('button', { name: 'Set new password' }));
    expect(await screen.findByText('login: password changed')).toBeInTheDocument();
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/auth/password/reset');
    expect(JSON.parse(fetchMock.mock.calls[0]![1]!.body as string)).toEqual({ token: 'abcdefghijklmnopqrstuvwxyz', password: 'a-long-new-password' });
  });

  it('offers a new link when the old one has expired', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ statusCode: 400, message: 'This reset link is invalid or has expired. Request a new one.' }), { status: 400 }),
    );
    renderAt('/reset-password/abcdefghijklmnopqrstuvwxyz');
    await userEvent.type(screen.getByLabelText(/^New password/), 'a-long-new-password');
    await userEvent.type(screen.getByLabelText('Repeat new password'), 'a-long-new-password');
    await userEvent.click(screen.getByRole('button', { name: 'Set new password' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/expired/);
    expect(screen.getByRole('link', { name: 'Request a new link' })).toHaveAttribute('href', '/forgot-password');
  });
});
