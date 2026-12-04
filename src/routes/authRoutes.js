const express = require('express');
const router = express.Router();
const authController = require('../controllers/authController');
const limits = require('../services/usageLimits');
const { logout } = require('../services/browserSession');
const whatsapp = require('../controllers/whatsappController');
const { protect } = require('../middlewares/auth');
const { 
  registerValidation, 
  loginValidation,
  updateProfileValidation 
} = require('../middlewares/validators');

router.post('/register', limits.middleware(limits.signup), registerValidation, authController.register);
router.post('/login', limits.middleware(limits.login), loginValidation, authController.login);

router.post('/logout', logout);
router.get('/me', protect, authController.getMe);
router.put('/me', protect, updateProfileValidation, authController.updateMe);
router.get('/me/whatsapp', protect, whatsapp.profile);
router.post('/me/whatsapp/challenge', protect, limits.middleware(limits.challenge), whatsapp.challenge);
router.delete('/me/whatsapp', protect, whatsapp.revoke);
router.get('/supabase-token', protect, authController.getSupabaseToken);

module.exports = router;
