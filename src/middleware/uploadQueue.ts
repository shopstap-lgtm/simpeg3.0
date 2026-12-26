import { Request, Response, NextFunction } from 'express';
import { getCurrentTenant, runWithTenant } from '../lib/tenantContext';

const MAX_CONCURRENT_UPLOADS = Number(process.env.MAX_CONCURRENT_UPLOADS || 3);

interface QueueWaiter {
  resolve: () => void;
}

let activeCount = 0;
const waitQueue: QueueWaiter[] = [];

export function getUploadQueueStats() {
  return {
    active: activeCount,
    queued: waitQueue.length,
    maxConcurrent: MAX_CONCURRENT_UPLOADS,
  };
}

function acquireSlot(): Promise<void> {
  if (activeCount < MAX_CONCURRENT_UPLOADS) {
    activeCount++;
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    waitQueue.push({ resolve });
  });
}

function releaseSlot() {
  if (waitQueue.length > 0) {
    const next = waitQueue.shift()!;
    next.resolve();
  } else {
    activeCount = Math.max(0, activeCount - 1);
  }
}

/**
 * FIFO Concurrency Queue middleware for heavy upload & file-processing routes.
 * Never drops requests: excess concurrent uploads wait in turn and are processed
 * sequentially while keeping RAM and CPU usage bounded.
 */
export function uploadQueueMiddleware(req: Request, res: Response, next: NextFunction) {
  const tenant = getCurrentTenant(req);
  let released = false;
  const done = () => {
    if (released) return;
    released = true;
    releaseSlot();
  };

  acquireSlot()
    .then(() => {
      res.once('finish', done);
      res.once('close', done);
      if (tenant) {
        runWithTenant(tenant, () => next());
      } else {
        next();
      }
    })
    .catch((err) => {
      done();
      next(err);
    });
}
