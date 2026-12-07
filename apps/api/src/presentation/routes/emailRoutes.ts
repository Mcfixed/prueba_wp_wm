import { Router } from 'express';
import { emailController } from '../controllers';
import { authenticate, authorize } from '../middleware';
import { Role } from '@prisma/client';

const router = Router();

router.use(authenticate);

// Remitente (solo lectura; se define en el backend/.env)
router.get('/sender', emailController.getSender);

// Correo de prueba (valida el SMTP del backend)
router.post('/test', authorize(Role.ADMIN, Role.OPERATOR), emailController.sendTestEmail);

// Destinatarios de avisos
router.get('/recipients', emailController.listRecipients);
router.post('/recipients', authorize(Role.ADMIN, Role.OPERATOR), emailController.createRecipient);
router.patch('/recipients/:id', authorize(Role.ADMIN, Role.OPERATOR), emailController.updateRecipient);
router.delete('/recipients/:id', authorize(Role.ADMIN), emailController.deleteRecipient);

export default router;
