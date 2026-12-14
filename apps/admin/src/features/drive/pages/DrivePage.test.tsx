import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import message from 'antd/es/message';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DriveNode } from '../model/types';
import { DrivePage } from './DrivePage';

const mocks = vi.hoisted(() => ({
  listSpaces: vi.fn(),
  listNodes: vi.fn(),
  listTrash: vi.fn(),
  createUploadSession: vi.fn(),
  signParts: vi.fn(),
  completeUpload: vi.fn(),
  abortUpload: vi.fn(),
}));

vi.mock('../api/driveApi', () => ({ driveApi: mocks }));

vi.mock('../../../app/guards/Perm', () => ({
  Perm: ({ children }: { children: ReactNode }) => children,
}));

vi.mock('../../../shared/hooks/useAuth', () => ({
  useAuth: () => ({ checkPermission: () => true }),
}));

function folder(id: string, name: string, parentId: string | null = null): DriveNode {
  return {
    id,
    spaceId: 'space-1',
    parentId,
    type: 'FOLDER',
    name,
    inheritAcl: true,
    fileId: null,
    contentType: null,
    sizeBytes: null,
    fileStatus: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const page = (items: DriveNode[]) => ({ items, nextCursor: null });

const ROOT = [folder('folder-a', 'A 目录'), folder('folder-b', 'B 目录')];

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <DrivePage />
    </QueryClientProvider>
  );
}

function breadcrumb() {
  return within(document.querySelector('.ant-breadcrumb') as HTMLElement);
}

describe('DrivePage listing', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    );
    vi.stubGlobal(
      'matchMedia',
      vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }))
    );
    mocks.listSpaces.mockResolvedValue([{ id: 'space-1', name: '个人空间', type: 'PERSONAL' }]);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    message.destroy();
  });

  it('keeps the current folder when the listing of a folder the user left arrives late', async () => {
    const lateFolderA = deferred<ReturnType<typeof page>>();
    mocks.listNodes.mockImplementation((_spaceId: string, parentId: string | null) =>
      parentId === 'folder-a' ? lateFolderA.promise : Promise.resolve(page(ROOT))
    );
    renderPage();

    fireEvent.click(await screen.findByTitle('A 目录'));
    await waitFor(() => expect(mocks.listNodes).toHaveBeenCalledWith('space-1', 'folder-a'));
    fireEvent.click(breadcrumb().getByText('根目录'));
    await waitFor(() =>
      expect(mocks.listNodes.mock.calls.filter(([, parentId]) => parentId === null)).toHaveLength(2)
    );

    await act(async () => {
      lateFolderA.resolve(page([folder('a-child', 'A 里的文件夹', 'folder-a')]));
      await lateFolderA.promise;
    });

    expect(screen.queryByText('A 里的文件夹')).not.toBeInTheDocument();
    expect(screen.getByTitle('A 目录')).toBeInTheDocument();
    expect(breadcrumb().queryByText('A 目录')).not.toBeInTheDocument();
  });

  it('refreshes the folder on screen, not the one an upload started in', async () => {
    const session = deferred<{ id: string; recommendedPartSizeBytes: number }>();
    mocks.listNodes.mockImplementation((_spaceId: string, parentId: string | null) =>
      Promise.resolve(
        page(
          parentId === 'folder-b'
            ? [folder('b-child', 'B 里的文件夹', 'folder-b')]
            : parentId === 'folder-a'
              ? []
              : ROOT
        )
      )
    );
    mocks.createUploadSession.mockReturnValue(session.promise);
    mocks.signParts.mockResolvedValue({ parts: [{ partNumber: 1, url: 'https://upload.test/1' }] });
    mocks.completeUpload.mockResolvedValue({ fileId: 'file-1', fileStatus: 'ACTIVE' });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, headers: new Headers({ etag: 'part-etag' }) })
    );
    renderPage();

    fireEvent.click(await screen.findByTitle('A 目录'));
    await waitFor(() => expect(mocks.listNodes).toHaveBeenCalledWith('space-1', 'folder-a'));
    const file = new File(['abc'], 'clip.mp4', { type: 'video/mp4' });
    fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [file] } });
    await waitFor(() =>
      expect(mocks.createUploadSession).toHaveBeenCalledWith('space-1', 'folder-a', file, undefined)
    );

    fireEvent.click(breadcrumb().getByText('根目录'));
    fireEvent.click(await screen.findByTitle('B 目录'));
    expect(await screen.findByText('B 里的文件夹')).toBeInTheDocument();
    mocks.listNodes.mockClear();

    session.resolve({ id: 'session-1', recommendedPartSizeBytes: 16 });
    await waitFor(() => expect(mocks.completeUpload).toHaveBeenCalled());
    await waitFor(() => expect(mocks.listNodes).toHaveBeenCalledWith('space-1', 'folder-b'));

    expect(mocks.listNodes).not.toHaveBeenCalledWith('space-1', 'folder-a');
    expect(screen.getByText('B 里的文件夹')).toBeInTheDocument();
    expect(breadcrumb().getByText('B 目录')).toBeInTheDocument();
  });

  it('reports a failed listing once', async () => {
    const error = vi.spyOn(message, 'error');
    mocks.listNodes.mockRejectedValue(new Error('boom'));
    renderPage();

    await waitFor(() => expect(error).toHaveBeenCalledWith('读取云盘目录失败'));
    expect(error).toHaveBeenCalledTimes(1);
  });
});
