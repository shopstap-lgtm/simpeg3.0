import { Server as SocketIOServer, Socket } from 'socket.io';
import prisma from '../lib/prisma';
import { getCurrentTenantSlug } from '../lib/tenantContext';

let ioInstance: SocketIOServer | null = null;

// Track online chat users: socketId -> { name, nip, isAdmin }
const onlineChatUsers = new Map<string, { name: string; nip?: string; isAdmin: boolean }>();

function broadcastOnlineCount() {
  if (!ioInstance) return;
  const slug = getCurrentTenantSlug();
  const uniqueKeys = new Set<string>();
  onlineChatUsers.forEach((u, sid) => {
    uniqueKeys.add(u.isAdmin ? `admin:${u.name}` : (u.nip || sid));
  });
  ioInstance.to(`chat_global_${slug}`).to(`chat_admin_${slug}`).emit('chat:online-count', {
    count: uniqueKeys.size
  });
}

export function emitCsMessage(employeeId: string, thread: any, message: any) {
  if (!ioInstance) return;
  const slug = getCurrentTenantSlug();
  const payload = { thread, message };
  ioInstance.to(`chat_emp_${slug}_${employeeId}`).emit('chat:cs-message', payload);
  ioInstance.to(`chat_admin_${slug}`).emit('chat:cs-message', payload);
}

export function emitGlobalMessage(message: any) {
  if (!ioInstance) return;
  const slug = getCurrentTenantSlug();
  ioInstance.to(`chat_global_${slug}`).to(`chat_admin_${slug}`).emit('chat:global-message', { message });
}

export function emitGlobalDelete(messageId: string) {
  if (!ioInstance) return;
  const slug = getCurrentTenantSlug();
  ioInstance.to(`chat_global_${slug}`).to(`chat_admin_${slug}`).emit('chat:global-deleted', { messageId });
}

export function emitCsMessageDeleted(employeeId: string, threadId: string, messageId: string) {
  if (!ioInstance) return;
  const slug = getCurrentTenantSlug();
  const payload = { threadId, messageId };
  ioInstance.to(`chat_emp_${slug}_${employeeId}`).emit('chat:cs-deleted', payload);
  ioInstance.to(`chat_admin_${slug}`).emit('chat:cs-deleted', payload);
}

export function emitCsThreadDeleted(employeeId: string, threadId: string) {
  if (!ioInstance) return;
  const slug = getCurrentTenantSlug();
  const payload = { threadId };
  ioInstance.to(`chat_emp_${slug}_${employeeId}`).emit('chat:cs-thread-deleted', payload);
  ioInstance.to(`chat_admin_${slug}`).emit('chat:cs-thread-deleted', payload);
}

export function initLiveChatSocket(io: SocketIOServer) {
  ioInstance = io;

  io.on('connection', (socket: Socket) => {
    socket.on('chat:join-employee', async (payload: { nip?: string }) => {
      try {
        const cleanNip = String(payload?.nip || '').replace(/\D/g, '');
        if (!cleanNip) return;

        const emp = await prisma.employee.findFirst({
          where: { nip: cleanNip, aktif: true },
          select: { id: true, nip: true, nama: true }
        });
        if (!emp) return;

        const slug = getCurrentTenantSlug();
        socket.join(`chat_emp_${slug}_${emp.id}`);
        socket.join(`chat_global_${slug}`);
        onlineChatUsers.set(socket.id, { name: emp.nama, nip: emp.nip, isAdmin: false });
        broadcastOnlineCount();
      } catch (e) {
        // Ignore socket join error
      }
    });

    socket.on('chat:join-admin', (payload: { name?: string }) => {
      const slug = getCurrentTenantSlug();
      socket.join(`chat_admin_${slug}`);
      socket.join(`chat_global_${slug}`);
      onlineChatUsers.set(socket.id, { name: payload?.name || 'Admin SIMPEG', isAdmin: true });
      broadcastOnlineCount();
    });

    socket.on('chat:typing', (payload: { roomType?: string; employeeId?: string; senderName?: string; isAdmin?: boolean; isTyping?: boolean }) => {
      if (!payload) return;
      if (payload.roomType === 'GLOBAL') {
        socket.to('chat_global').emit('chat:typing', payload);
      } else if (payload.roomType === 'CS') {
        if (payload.isAdmin && payload.employeeId) {
          socket.to(`chat_emp_${payload.employeeId}`).emit('chat:typing', payload);
        } else if (payload.employeeId) {
          socket.to('chat_admin').emit('chat:typing', payload);
        }
      }
    });

    socket.on('disconnect', () => {
      if (onlineChatUsers.has(socket.id)) {
        onlineChatUsers.delete(socket.id);
        broadcastOnlineCount();
      }
    });
  });
}
