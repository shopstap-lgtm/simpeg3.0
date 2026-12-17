import { fork, ChildProcess } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { ProcessNcrFileItem, ProcessNcrProgress, ProcessNcrResult } from './ncrPdfService';

export type NcrJobStatus = 'queued' | 'processing' | 'completed' | 'failed';

export interface NcrUploadJobState {
  jobId: string;
  tenantSlug: string;
  bulan: number;
  tahun: number;
  mergeExisting: boolean;
  totalFiles: number;
  fileNames: string[];
  status: NcrJobStatus;
  progress: ProcessNcrProgress;
  result: ProcessNcrResult | null;
  error: string | null;
  createdAt: number;
  updatedAt: number;
  completedAt: number | null;
}

interface QueuedJobInternal {
  job: NcrUploadJobState;
  files: ProcessNcrFileItem[];
  uploadedBy: string;
}

const jobs = new Map<string, NcrUploadJobState>();
const queue: QueuedJobInternal[] = [];
let activeChild: ChildProcess | null = null;
let activeJobId: string | null = null;

const JOB_TTL_MS = 2 * 60 * 60 * 1000;

function cleanupFiles(files: ProcessNcrFileItem[]) {
  for (const f of files) {
    try {
      if (f?.filePath && fs.existsSync(f.filePath)) {
        fs.unlinkSync(f.filePath);
      }
    } catch {
      // Ignore cleanup errors
    }
  }
}

function pruneOldJobs() {
  const cutoff = Date.now() - JOB_TTL_MS;
  for (const [id, job] of jobs.entries()) {
    if ((job.status === 'completed' || job.status === 'failed') && (job.completedAt || job.updatedAt) < cutoff) {
      jobs.delete(id);
    }
  }
}

function resolveWorkerScript(): { scriptPath: string; execArgv: string[] } {
  const distWorker = path.resolve(__dirname, '../workers/ncrUploadWorker.js');
  if (fs.existsSync(distWorker)) {
    return { scriptPath: distWorker, execArgv: [] };
  }
  const srcWorker = path.resolve(__dirname, '../workers/ncrUploadWorker.ts');
  return { scriptPath: srcWorker, execArgv: ['-r', 'ts-node/register/transpile-only'] };
}

function pumpQueue() {
  if (activeChild || queue.length === 0) return;

  const nextItem = queue.shift()!;
  const { job, files, uploadedBy } = nextItem;
  activeJobId = job.jobId;
  job.status = 'processing';
  job.updatedAt = Date.now();
  job.progress = {
    ...job.progress,
    stage: 'preparing',
    percent: Math.max(job.progress.percent, 2),
    message: `Memulai pemrosesan bertahap (${files.length} berkas)...`
  };

  const { scriptPath, execArgv } = resolveWorkerScript();
  const child = fork(scriptPath, [], {
    execArgv,
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe', 'ipc']
  });
  activeChild = child;

  let settled = false;
  let lastStderr = '';

  child.stdout?.on('data', (chunk: Buffer) => {
    const line = chunk.toString('utf8').trim();
    if (line) console.log(`[ncrWorker:${job.jobId.slice(0, 6)}] ${line}`);
  });

  child.stderr?.on('data', (chunk: Buffer) => {
    const text = chunk.toString('utf8').trim();
    if (text) {
      lastStderr = text.slice(-400);
      console.warn(`[ncrWorker:${job.jobId.slice(0, 6)}] ${text}`);
    }
  });

  child.on('message', (msg: any) => {
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'progress' && msg.progress) {
      job.progress = msg.progress;
      job.updatedAt = Date.now();
      return;
    }

    if (msg.type === 'done' && !settled) {
      settled = true;
      job.status = 'completed';
      job.result = msg.result;
      job.progress = {
        ...job.progress,
        stage: 'completed',
        percent: 100,
        keptPages: msg.result?.totalFilteredPages ?? job.progress.keptPages,
        matchedEmployees: msg.result?.totalEmployeesMatched ?? job.progress.matchedEmployees,
        message: 'Pemrosesan NCR Gaji selesai.'
      };
      job.updatedAt = Date.now();
      job.completedAt = Date.now();
      return;
    }

    if (msg.type === 'error' && !settled) {
      settled = true;
      job.status = 'failed';
      job.error = msg.message || 'Gagal memproses berkas PDF master NCR Gaji.';
      job.updatedAt = Date.now();
      job.completedAt = Date.now();
    }
  });

  child.on('exit', (code, signal) => {
    activeChild = null;
    activeJobId = null;
    cleanupFiles(files);

    if (!settled) {
      settled = true;
      job.status = 'failed';
      job.error =
        lastStderr ||
        `Proses background NCR berhenti (code=${code ?? 'null'}, signal=${signal ?? 'none'}).`;
      job.updatedAt = Date.now();
      job.completedAt = Date.now();
    }

    setImmediate(pumpQueue);
  });

  child.on('error', (err) => {
    activeChild = null;
    activeJobId = null;
    cleanupFiles(files);
    if (!settled) {
      settled = true;
      job.status = 'failed';
      job.error = err?.message || 'Gagal menjalankan worker pemrosesan NCR.';
      job.updatedAt = Date.now();
      job.completedAt = Date.now();
    }
    setImmediate(pumpQueue);
  });

  child.send({
    tenantSlug: job.tenantSlug,
    files,
    bulan: job.bulan,
    tahun: job.tahun,
    uploadedBy,
    mergeExisting: job.mergeExisting
  });
}

export const ncrJobManager = {
  enqueueJob(params: {
    tenantSlug: string;
    files: ProcessNcrFileItem[];
    bulan: number;
    tahun: number;
    uploadedBy: string;
    mergeExisting: boolean;
  }): NcrUploadJobState {
    pruneOldJobs();

    const jobId = crypto.randomBytes(8).toString('hex');
    const now = Date.now();
    const isBusy = Boolean(activeChild || queue.length > 0);
    const job: NcrUploadJobState = {
      jobId,
      tenantSlug: params.tenantSlug,
      bulan: params.bulan,
      tahun: params.tahun,
      mergeExisting: params.mergeExisting,
      totalFiles: params.files.length,
      fileNames: params.files.map(f => f.fileName),
      status: isBusy ? 'queued' : 'processing',
      progress: {
        stage: 'preparing',
        percent: 1,
        fileIndex: 0,
        totalFiles: params.files.length,
        fileName: params.files[0]?.fileName || '',
        currentPage: 0,
        totalPages: 0,
        keptPages: 0,
        matchedEmployees: 0,
        message: isBusy
          ? 'Dalam antrean, menunggu proses NCR sebelumnya selesai...'
          : 'Menyiapkan worker pemrosesan PDF NCR...'
      },
      result: null,
      error: null,
      createdAt: now,
      updatedAt: now,
      completedAt: null
    };

    jobs.set(jobId, job);
    queue.push({ job, files: params.files, uploadedBy: params.uploadedBy });
    pumpQueue();

    return job;
  },

  getJob(jobId: string, tenantSlug: string): NcrUploadJobState | null {
    const job = jobs.get(jobId);
    if (!job || job.tenantSlug !== tenantSlug) return null;
    return job;
  },

  getActiveJobForTenant(tenantSlug: string): NcrUploadJobState | null {
    if (activeJobId) {
      const active = jobs.get(activeJobId);
      if (active && active.tenantSlug === tenantSlug) return active;
    }
    for (const item of queue) {
      if (item.job.tenantSlug === tenantSlug) return item.job;
    }
    return null;
  }
};
