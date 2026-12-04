const jwt = require('jsonwebtoken');
const { getCookie } = require('../services/browserSession');
const User = require('../models/User');

exports.protect = async (req, res, next) => {
  try {
    let token = getCookie(req);

    if (!token && req.headers.authorization?.startsWith('Bearer ')) {
      token = req.headers.authorization.split(' ')[1];
    }

    if (!token) {
      return res.status(401).json({
        success: false,
        message: 'Acesso nao autorizado. Token nao fornecido'
      });
    }

    try {
      const decoded = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'] });
      const user = await User.findById(decoded.id);
      
      if (!user) {
        return res.status(401).json({
          success: false,
          message: 'Usuario nao encontrado'
        });
      }

      if (!user.active) {
        return res.status(401).json({
          success: false,
          message: 'Conta desativada'
        });
      }

      res.set('Cache-Control', 'no-store');
      req.user = user;
      next();
    } catch (error) {
      return res.status(401).json({
        success: false,
        message: 'Token invalido ou expirado'
      });
    }
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Erro na autenticacao',
      error: error.message
    });
  }
};

exports.authorize = (...roles) => {
  return (req, res, next) => {
    if (!roles.includes(req.user.role)) {
      return res.status(403).json({
        success: false,
        message: 'Voce nao tem permissao para acessar este recurso'
      });
    }
    next();
  };
};

exports.authorizeSelfOrAdmin = (paramKey = 'id') => {
  return (req, res, next) => {
    if (req.user.role === 'admin') {
      return next();
    }

    if (req.params[paramKey] && req.params[paramKey].toString() === req.user._id.toString()) {
      return next();
    }

    return res.status(403).json({
      success: false,
      message: 'Voce nao tem permissao para acessar este recurso'
    });
  };
};
