import { Request, Response } from 'express';
import path from 'path';
import prisma from '../lib/prisma';
import { uploadToStorage } from '../lib/supabase';
import { getKecamatanName } from '../lib/tenantContext';
import { invalidateAdminSidebarCache } from '../middleware/requireAdmin';
import { emitCsMessage, emitCsMessageDeleted, emitCsThreadDeleted, emitGlobalDelete, emitGlobalMessage } from '../sockets/liveChatSocket';

function detectChatMediaType(mimetype: string, filename: string): 'image' | 'video' | 'pdf' | 'file' {
  const mime = (mimetype || '').toLowerCase();
  const ext = path.extname(filename || '').toLowerCase();
  if (mime.startsWith('image/') || ['.png', '.jpg', '.jpeg', '.webp', '.gif'].includes(ext)) return 'image';
  if (mime.startsWith('video/') || ['.mp4', '.webm', '.mov'].includes(ext)) return 'video';
  if (mime === 'application/pdf' || ext === '.pdf') return 'pdf';
  return 'file';
}

function formatMediaPreview(mediaType: 'image' | 'video' | 'pdf' | 'file', caption: string): string {
  const label = mediaType === 'image' ? '📷 Foto' : mediaType === 'video' ? '🎬 Video' : mediaType === 'pdf' ? '📄 PDF' : '📎 Berkas';
  return caption ? `${label}: ${caption}`.slice(0, 160) : label;
}

function buildMediaPayload(url: string, mediaType: 'image' | 'video' | 'pdf' | 'file', originalName: string, size: number, caption: string): string {
  const meta = JSON.stringify({ url, type: mediaType, name: originalName, size });
  return caption ? `[MEDIA:${meta}]\n${caption}` : `[MEDIA:${meta}]`;
}

function cleanNip(raw: any): string {
  return String(raw || '').replace(/\D/g, '');
}

async function findVerifiedEmployee(rawNip: any) {
  const nip = cleanNip(rawNip);
  if (nip.length < 8) return null;
  return prisma.employee.findFirst({
    where: { nip, aktif: true },
    include: { unit: { select: { id: true, namaUnit: true } } }
  });
}

export const liveChatController = {
  // =========================================================
  // PUBLIC WIDGET API (Verifikasi NIP Pegawai SIMPEG)
  // =========================================================
  verifyAndLoad: async (req: Request, res: Response) => {
    try {
      const emp = await findVerifiedEmployee(req.body?.nip || req.query?.nip);
      if (!emp) {
        return res.status(404).json({
          success: false,
          message: 'NIP tidak ditemukan atau pegawai tidak aktif di database SIMPEG.'
        });
      }

      const thread = await prisma.chatThread.findUnique({
        where: { employeeId: emp.id }
      });

      const [csMessages, globalMessages] = await Promise.all([
        thread
          ? prisma.chatMessage.findMany({
              where: { threadId: thread.id, roomType: 'CS' },
              orderBy: { createdAt: 'asc' },
              take: 100
            })
          : Promise.resolve([]),
        prisma.chatMessage.findMany({
          where: { roomType: 'GLOBAL' },
          orderBy: { createdAt: 'desc' },
          take: 80
        })
      ]);

      return res.json({
        success: true,
        employee: {
          id: emp.id,
          nip: emp.nip,
          nama: emp.nama,
          jabatan: emp.jabatan || 'Pegawai',
          unitNama: emp.unit?.namaUnit || '-'
        },
        thread: thread || {
          id: null,
          unreadEmployeeCount: 0
        },
        csMessages,
        globalMessages: globalMessages.reverse()
      });
    } catch (error) {
      console.error('[liveChatController.verifyAndLoad] Error:', error);
      return res.status(500).json({ success: false, message: 'Gagal memuat data Live Chat.' });
    }
  },

  markEmployeeCsRead: async (req: Request, res: Response) => {
    try {
      const emp = await findVerifiedEmployee(req.body?.nip);
      if (!emp) {
        return res.status(401).json({ success: false, message: 'Verifikasi NIP diperlukan.' });
      }
      await prisma.chatThread.updateMany({
        where: { employeeId: emp.id },
        data: { unreadEmployeeCount: 0 }
      });
      return res.json({ success: true });
    } catch (error) {
      return res.status(500).json({ success: false });
    }
  },

  sendPublicMessage: async (req: Request, res: Response) => {
    try {
      const emp = await findVerifiedEmployee(req.body?.nip);
      if (!emp) {
        return res.status(401).json({
          success: false,
          message: 'NIP tidak terverifikasi. Silakan verifikasi NIP terlebih dahulu.'
        });
      }

      const roomType = req.body?.roomType === 'GLOBAL' ? 'GLOBAL' : 'CS';
      const text = String(req.body?.message || '').trim();
      if (!text) {
        return res.status(400).json({ success: false, message: 'Pesan tidak boleh kosong.' });
      }
      if (text.length > 1000) {
        return res.status(400).json({ success: false, message: 'Pesan maksimal 1000 karakter.' });
      }

      const unitNama = emp.unit?.namaUnit || '-';

      if (roomType === 'GLOBAL') {
        const msg = await prisma.chatMessage.create({
          data: {
            roomType: 'GLOBAL',
            senderType: 'EMPLOYEE',
            senderNip: emp.nip,
            senderName: emp.nama,
            senderUnit: unitNama,
            message: text
          }
        });
        emitGlobalMessage(msg);
        return res.json({ success: true, message: msg });
      }

      // CS (Private 1-on-1 dengan Admin)
      const now = new Date();
      const thread = await prisma.chatThread.upsert({
        where: { employeeId: emp.id },
        update: {
          lastMessage: text.slice(0, 160),
          lastMessageAt: now,
          unreadAdminCount: { increment: 1 },
          unreadEmployeeCount: 0
        },
        create: {
          employeeId: emp.id,
          lastMessage: text.slice(0, 160),
          lastMessageAt: now,
          unreadAdminCount: 1,
          unreadEmployeeCount: 0
        },
        include: {
          employee: {
            include: { unit: { select: { namaUnit: true } } }
          }
        }
      });

      const msg = await prisma.chatMessage.create({
        data: {
          roomType: 'CS',
          threadId: thread.id,
          senderType: 'EMPLOYEE',
          senderNip: emp.nip,
          senderName: emp.nama,
          senderUnit: unitNama,
          message: text
        }
      });

      invalidateAdminSidebarCache();
      emitCsMessage(emp.id, thread, msg);

      return res.json({ success: true, thread, message: msg });
    } catch (error) {
      console.error('[liveChatController.sendPublicMessage] Error:', error);
      return res.status(500).json({ success: false, message: 'Gagal mengirim pesan.' });
    }
  },

  // =========================================================
  // ADMIN PANEL LIVE CHAT (/admin/live-chat)
  // =========================================================
  showAdmin: async (req: Request, res: Response) => {
    try {
      const user = (req as any).session?.user || null;

      const [threads, globalMessages] = await Promise.all([
        prisma.chatThread.findMany({
          orderBy: { lastMessageAt: 'desc' },
          include: {
            employee: {
              include: { unit: { select: { namaUnit: true } } }
            }
          }
        }),
        prisma.chatMessage.findMany({
          where: { roomType: 'GLOBAL' },
          orderBy: { createdAt: 'desc' },
          take: 100
        })
      ]);

      return res.render('admin/live-chat', {
        title: 'Live Chat Pegawai - Admin SIMPEG',
        page: 'admin-live-chat',
        user,
        threads,
        globalMessages: globalMessages.reverse()
      });
    } catch (error) {
      console.error('[liveChatController.showAdmin] Error:', error);
      return res.status(500).send('Gagal memuat halaman Live Chat Admin.');
    }
  },

  getAdminThreadMessages: async (req: Request, res: Response) => {
    try {
      const threadId = String(req.params.threadId || '');
      const thread = await prisma.chatThread.findUnique({
        where: { id: threadId },
        include: {
          employee: {
            include: { unit: { select: { namaUnit: true } } }
          }
        }
      });

      if (!thread) {
        return res.status(404).json({ success: false, message: 'Percakapan tidak ditemukan.' });
      }

      if (thread.unreadAdminCount > 0) {
        await prisma.chatThread.update({
          where: { id: threadId },
          data: { unreadAdminCount: 0 }
        });
        invalidateAdminSidebarCache();
      }

      const messages = await prisma.chatMessage.findMany({
        where: { threadId, roomType: 'CS' },
        orderBy: { createdAt: 'asc' },
        take: 200
      });

      return res.json({ success: true, thread: { ...thread, unreadAdminCount: 0 }, messages });
    } catch (error) {
      console.error('[liveChatController.getAdminThreadMessages] Error:', error);
      return res.status(500).json({ success: false, message: 'Gagal memuat pesan.' });
    }
  },

  sendAdminReply: async (req: Request, res: Response) => {
    try {
      const user = (req as any).session?.user;
      const mode = req.body?.mode === 'GLOBAL' ? 'GLOBAL' : 'CS';
      const text = String(req.body?.message || '').trim();

      if (!text) {
        return res.status(400).json({ success: false, message: 'Pesan tidak boleh kosong.' });
      }
      if (text.length > 1000) {
        return res.status(400).json({ success: false, message: 'Pesan maksimal 1000 karakter.' });
      }

      const senderName = user?.namaLengkap || user?.username || 'Admin SIMPEG';

      if (mode === 'GLOBAL') {
        const msg = await prisma.chatMessage.create({
          data: {
            roomType: 'GLOBAL',
            senderType: 'ADMIN',
            senderName,
            senderUnit: `Admin Korwil ${getKecamatanName()}`,
            message: text
          }
        });
        emitGlobalMessage(msg);
        return res.json({ success: true, message: msg });
      }

      const threadId = String(req.body?.threadId || '');
      const thread = await prisma.chatThread.findUnique({
        where: { id: threadId },
        include: {
          employee: {
            include: { unit: { select: { namaUnit: true } } }
          }
        }
      });
      if (!thread) {
        return res.status(404).json({ success: false, message: 'Percakapan pegawai tidak ditemukan.' });
      }

      const now = new Date();
      const updatedThread = await prisma.chatThread.update({
        where: { id: thread.id },
        data: {
          lastMessage: text.slice(0, 160),
          lastMessageAt: now,
          unreadAdminCount: 0,
          unreadEmployeeCount: { increment: 1 }
        },
        include: {
          employee: {
            include: { unit: { select: { namaUnit: true } } }
          }
        }
      });

      const msg = await prisma.chatMessage.create({
        data: {
          roomType: 'CS',
          threadId: thread.id,
          senderType: 'ADMIN',
          senderName,
          senderUnit: `Admin Korwil ${getKecamatanName()}`,
          message: text
        }
      });

      invalidateAdminSidebarCache();
      emitCsMessage(thread.employeeId, updatedThread, msg);

      return res.json({ success: true, thread: updatedThread, message: msg });
    } catch (error) {
      console.error('[liveChatController.sendAdminReply] Error:', error);
      return res.status(500).json({ success: false, message: 'Gagal mengirim balasan.' });
    }
  },

  deleteGlobalMessage: async (req: Request, res: Response) => {
    try {
      const messageId = String(req.params.messageId || '');
      await prisma.chatMessage.deleteMany({
        where: { id: messageId, roomType: 'GLOBAL' }
      });
      emitGlobalDelete(messageId);
      return res.json({ success: true });
    } catch (error) {
      return res.status(500).json({ success: false, message: 'Gagal menghapus pesan.' });
    }
  },

  deleteCsMessage: async (req: Request, res: Response) => {
    try {
      const messageId = String(req.params.messageId || '');
      const msg = await prisma.chatMessage.findUnique({
        where: { id: messageId },
        include: { thread: true }
      });
      if (!msg || msg.roomType !== 'CS') {
        return res.status(404).json({ success: false, message: 'Pesan tidak ditemukan.' });
      }
      await prisma.chatMessage.delete({ where: { id: messageId } });

      if (msg.threadId && msg.thread) {
        const latest = await prisma.chatMessage.findFirst({
          where: { threadId: msg.threadId, roomType: 'CS' },
          orderBy: { createdAt: 'desc' }
        });
        await prisma.chatThread.update({
          where: { id: msg.threadId },
          data: {
            lastMessage: latest ? latest.message.slice(0, 160) : null,
            lastMessageAt: latest ? latest.createdAt : msg.thread.createdAt
          }
        });
        emitCsMessageDeleted(msg.thread.employeeId, msg.threadId, messageId);
      }

      return res.json({ success: true });
    } catch (error) {
      console.error('[liveChatController.deleteCsMessage] Error:', error);
      return res.status(500).json({ success: false, message: 'Gagal menghapus pesan.' });
    }
  },

  deleteCsThread: async (req: Request, res: Response) => {
    try {
      const threadId = String(req.params.threadId || '');
      const thread = await prisma.chatThread.findUnique({ where: { id: threadId } });
      if (!thread) {
        return res.status(404).json({ success: false, message: 'Percakapan tidak ditemukan.' });
      }
      await prisma.chatThread.delete({ where: { id: threadId } });
      invalidateAdminSidebarCache();
      emitCsThreadDeleted(thread.employeeId, threadId);
      return res.json({ success: true });
    } catch (error) {
      console.error('[liveChatController.deleteCsThread] Error:', error);
      return res.status(500).json({ success: false, message: 'Gagal menghapus percakapan.' });
    }
  },

  uploadPublicMedia: async (req: Request, res: Response) => {
    try {
      const emp = await findVerifiedEmployee(req.body?.nip);
      if (!emp) {
        return res.status(401).json({ success: false, message: 'Verifikasi NIP diperlukan.' });
      }
      const file = req.file;
      if (!file) {
        return res.status(400).json({ success: false, message: 'Pilih berkas untuk dikirim.' });
      }

      const roomType = req.body?.roomType === 'GLOBAL' ? 'GLOBAL' : 'CS';
      const caption = String(req.body?.caption || '').trim().slice(0, 500);
      const ext = path.extname(file.originalname || '').toLowerCase();
      const base = path.basename(file.originalname || 'file', ext).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 60);
      const safeName = `${Date.now()}_${base}${ext}`;

      const uploaded = await uploadToStorage('live-chat', file.buffer, file.mimetype, '', safeName);
      if (!uploaded) {
        return res.status(500).json({ success: false, message: 'Gagal menyimpan berkas.' });
      }

      const mediaType = detectChatMediaType(file.mimetype, file.originalname);
      const messageBody = buildMediaPayload(uploaded.url, mediaType, file.originalname, file.size, caption);
      const unitNama = emp.unit?.namaUnit || '-';

      if (roomType === 'GLOBAL') {
        const msg = await prisma.chatMessage.create({
          data: {
            roomType: 'GLOBAL',
            senderType: 'EMPLOYEE',
            senderNip: emp.nip,
            senderName: emp.nama,
            senderUnit: unitNama,
            message: messageBody
          }
        });
        emitGlobalMessage(msg);
        return res.json({ success: true, message: msg });
      }

      const now = new Date();
      const previewText = formatMediaPreview(mediaType, caption);
      const thread = await prisma.chatThread.upsert({
        where: { employeeId: emp.id },
        update: {
          lastMessage: previewText,
          lastMessageAt: now,
          unreadAdminCount: { increment: 1 },
          unreadEmployeeCount: 0
        },
        create: {
          employeeId: emp.id,
          lastMessage: previewText,
          lastMessageAt: now,
          unreadAdminCount: 1,
          unreadEmployeeCount: 0
        },
        include: { employee: { include: { unit: { select: { namaUnit: true } } } } }
      });

      const msg = await prisma.chatMessage.create({
        data: {
          roomType: 'CS',
          threadId: thread.id,
          senderType: 'EMPLOYEE',
          senderNip: emp.nip,
          senderName: emp.nama,
          senderUnit: unitNama,
          message: messageBody
        }
      });

      invalidateAdminSidebarCache();
      emitCsMessage(emp.id, thread, msg);
      return res.json({ success: true, thread, message: msg });
    } catch (error) {
      console.error('[liveChatController.uploadPublicMedia] Error:', error);
      return res.status(500).json({ success: false, message: 'Gagal mengirim media.' });
    }
  },

  uploadAdminMedia: async (req: Request, res: Response) => {
    try {
      const user = (req as any).session?.user;
      const file = req.file;
      if (!file) {
        return res.status(400).json({ success: false, message: 'Pilih berkas untuk dikirim.' });
      }

      const mode = req.body?.mode === 'GLOBAL' ? 'GLOBAL' : 'CS';
      const caption = String(req.body?.caption || '').trim().slice(0, 500);
      const senderName = user?.namaLengkap || user?.username || 'Admin SIMPEG';
      const ext = path.extname(file.originalname || '').toLowerCase();
      const base = path.basename(file.originalname || 'file', ext).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 60);
      const safeName = `${Date.now()}_${base}${ext}`;

      const uploaded = await uploadToStorage('live-chat', file.buffer, file.mimetype, '', safeName);
      if (!uploaded) {
        return res.status(500).json({ success: false, message: 'Gagal menyimpan berkas.' });
      }

      const mediaType = detectChatMediaType(file.mimetype, file.originalname);
      const messageBody = buildMediaPayload(uploaded.url, mediaType, file.originalname, file.size, caption);

      if (mode === 'GLOBAL') {
        const msg = await prisma.chatMessage.create({
          data: {
            roomType: 'GLOBAL',
            senderType: 'ADMIN',
            senderName,
            senderUnit: `Admin Korwil ${getKecamatanName()}`,
            message: messageBody
          }
        });
        emitGlobalMessage(msg);
        return res.json({ success: true, message: msg });
      }

      const threadId = String(req.body?.threadId || '');
      const thread = await prisma.chatThread.findUnique({
        where: { id: threadId },
        include: { employee: { include: { unit: { select: { namaUnit: true } } } } }
      });
      if (!thread) {
        return res.status(404).json({ success: false, message: 'Percakapan pegawai tidak ditemukan.' });
      }

      const now = new Date();
      const previewText = formatMediaPreview(mediaType, caption);
      const updatedThread = await prisma.chatThread.update({
        where: { id: thread.id },
        data: {
          lastMessage: previewText,
          lastMessageAt: now,
          unreadAdminCount: 0,
          unreadEmployeeCount: { increment: 1 }
        },
        include: { employee: { include: { unit: { select: { namaUnit: true } } } } }
      });

      const msg = await prisma.chatMessage.create({
        data: {
          roomType: 'CS',
          threadId: thread.id,
          senderType: 'ADMIN',
          senderName,
          senderUnit: `Admin Korwil ${getKecamatanName()}`,
          message: messageBody
        }
      });

      invalidateAdminSidebarCache();
      emitCsMessage(thread.employeeId, updatedThread, msg);
      return res.json({ success: true, thread: updatedThread, message: msg });
    } catch (error) {
      console.error('[liveChatController.uploadAdminMedia] Error:', error);
      return res.status(500).json({ success: false, message: 'Gagal mengirim media.' });
    }
  }
};
