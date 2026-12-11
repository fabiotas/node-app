const { publicArea, sharingChanges, areaMetadata } = require('../services/areaSharing');
const Area = require('../models/Area');
const Booking = require('../models/Booking');
const Visit = require('../models/Visit');
const Occupancy = require('../models/Occupancy');
const agenda = require('../services/agendaService');
const { validationResult } = require('express-validator');
const { validateSpecialPrice } = require('../middlewares/validators');

// @desc    Obter todas as areas (publico)
// @route   GET /api/areas
// @access  Public
exports.getAllAreas = async (req, res) => {
  try {
    const { page: requestedPage = '1', limit: requestedLimit = '10', search = '', located } = req.query;
    if (typeof requestedPage !== 'string' || !/^\d{1,4}$/.test(requestedPage) ||
        typeof requestedLimit !== 'string' || !/^\d{1,3}$/.test(requestedLimit) ||
        typeof search !== 'string' || search.length > 100 ||
        (located !== undefined && located !== 'true')) {
      return res.status(400).json({ success: false, message: 'Parâmetros de busca inválidos.' });
    }
    const page = Number(requestedPage);
    const limit = Number(requestedLimit);
    if (page < 1 || page > 1000 || limit < 1 || limit > 50) {
      return res.status(400).json({ success: false, message: 'Página ou limite fora do intervalo permitido.' });
    }

    const query = { ...publicArea };
    if (located === 'true') query['coordinates.latitude'] = { $type: 'number' };
    const term = search.trim();
    if (term) {
      const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      query.$and = [{ $or: ['name', 'description', 'address'].map(field => ({
        [field]: { $regex: escaped, $options: 'i' }
      })) }];
    }

    const areas = await Area.find(query)
      .populate('owner', 'name email')
      .limit(limit)
      .skip((page - 1) * limit)
      .sort({ createdAt: -1, _id: -1 });

    const total = await Area.countDocuments(query);

    res.json({
      success: true,
      count: areas.length,
      data: areas,
      pagination: {
        currentPage: parseInt(page),
        totalPages: Math.ceil(total / limit),
        totalItems: total,
        itemsPerPage: parseInt(limit)
      }
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Erro ao buscar areas',
      error: error.message
    });
  }
};

// @desc    Obter areas do usuario logado
// @route   GET /api/areas/my
// @access  Private
exports.getMyAreas = async (req, res) => {
  try {
    const areas = await Area.find({ owner: req.user._id })
      .sort({ createdAt: -1 });

    res.json({
      success: true,
      count: areas.length,
      data: areas.map(area => ({ ...area.toJSON(), whatsapp: area.whatsapp || null }))
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Erro ao buscar suas areas',
      error: error.message
    });
  }
};

// @desc    Obter area por ID
// @route   GET /api/areas/:id
// @access  Public
exports.getAreaById = async (req, res) => {
  try {
    const area = await Area.findOne({ _id: req.params.id, ...publicArea })
      .populate('owner', 'name email');
    
    if (!area) {
      return res.status(404).json({
        success: false,
        message: 'Area nao encontrada'
      });
    }

    res.json({ success: true, data: area });
  } catch (error) {
    if (error.kind === 'ObjectId') {
      return res.status(400).json({
        success: false,
        message: 'ID de area invalido'
      });
    }
    res.status(500).json({
      success: false,
      message: 'Erro ao buscar area',
      error: error.message
    });
  }
};

// @desc    Criar nova area
// @route   POST /api/areas
// @access  Private
exports.createArea = async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        message: 'Erros de validacao',
        errors: errors.array()
      });
    }

    const { name, description, address, bairro, nomeCidade, whatsapp, showWhatsapp, pricePerDay, maxGuests, amenities, images, specialPrices, faqs } = req.body;

    // Validar preços especiais se fornecidos
    if (specialPrices && Array.isArray(specialPrices)) {
      for (const price of specialPrices) {
        const validationError = validateSpecialPrice(price);
        if (validationError) {
          return res.status(400).json({
            success: false,
            message: `Erro de validação no preço especial: ${validationError}`
          });
        }
      }
    }

    // Validar FAQs se fornecidos
    if (faqs && Array.isArray(faqs)) {
      for (const faq of faqs) {
        if (!faq.question || !faq.answer) {
          return res.status(400).json({
            success: false,
            message: 'Cada FAQ deve ter question e answer'
          });
        }
        if (faq.question.length > 500) {
          return res.status(400).json({
            success: false,
            message: 'Pergunta deve ter no maximo 500 caracteres'
          });
        }
        if (faq.answer.length > 2000) {
          return res.status(400).json({
            success: false,
            message: 'Resposta deve ter no maximo 2000 caracteres'
          });
        }
      }
    }

    const imageArray = images || [];
    const sharing = sharingChanges(req.body, null, imageArray);
    const area = await Area.create({
      name,
      description,
      address,
      coordinates: req.body.coordinates,
      bairro,
      nomeCidade,
      whatsapp,
      showWhatsapp: showWhatsapp || false,
      pricePerDay,
      maxGuests,
      amenities: amenities || [],
      images: imageArray,
      ...sharing,
      specialPrices: specialPrices || [],
      faqs: faqs || [],
      owner: req.user._id,
      approvalStatus: req.user.role === 'admin' ? 'approved' : 'pending'
    });

    res.status(201).json({
      success: true,
      message: 'Area criada com sucesso',
      data: area
    });
  } catch (error) {
    if (error.status === 400) return res.status(400).json({ success: false, message: error.message });
    res.status(500).json({
      success: false,
      message: 'Erro ao criar area',
      error: error.message
    });
  }
};

// @desc    Atualizar area
// @route   PUT /api/areas/:id
// @access  Private (apenas dono)
exports.updateArea = async (req, res) => {
  try {
    
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        message: 'Erros de validacao',
        errors: errors.array()
      });
    }

    let area = await Area.findById(req.params.id);
    
    if (!area) {
      return res.status(404).json({
        success: false,
        message: 'Area nao encontrada'
      });
    }

    // Verifica se o usuario e o dono da area
    if (area.owner.toString() !== req.user._id.toString() && req.user.role !== 'admin') {
      return res.status(403).json({
        success: false,
        message: 'Voce nao tem permissao para editar esta area'
      });
    }

    const { name, description, address, bairro, nomeCidade, whatsapp, showWhatsapp, pricePerDay, maxGuests, amenities, images, active, specialPrices, faqs } = req.body;

    // Debug: verificar o que está sendo recebido


    if (name !== undefined) area.name = name;
    if (description !== undefined) area.description = description;
    if (address !== undefined) area.address = address;
    if (req.body.coordinates !== undefined) area.coordinates = req.body.coordinates;
    if (bairro !== undefined) {
      area.bairro = bairro === '' ? null : bairro;
    }
    if (nomeCidade !== undefined) {
      area.nomeCidade = nomeCidade === '' ? null : nomeCidade;
    }
    if (whatsapp !== undefined) {
      area.whatsapp = whatsapp === '' ? null : whatsapp;
    }
    if (typeof showWhatsapp === 'boolean') area.showWhatsapp = showWhatsapp;
    if (pricePerDay !== undefined) area.pricePerDay = pricePerDay;
    if (maxGuests !== undefined) area.maxGuests = maxGuests;
    if (amenities) area.amenities = amenities;
    if (images !== undefined || req.body.shareImageIndex !== undefined || req.body.shareImage !== undefined) {
      const gallery = images ?? area.images;
      Object.assign(area, sharingChanges(req.body, area, gallery));
      if (images !== undefined) area.images = gallery;
    }
    if (typeof active === 'boolean') area.active = active;
    
    // Processar specialPrices se fornecido
    if (specialPrices !== undefined) {
      if (!Array.isArray(specialPrices)) {
        return res.status(400).json({
          success: false,
          message: 'specialPrices deve ser um array'
        });
      }

      // Validar todos os preços especiais
      for (const price of specialPrices) {
        const validationError = validateSpecialPrice(price);
        if (validationError) {
          return res.status(400).json({
            success: false,
            message: `Erro de validação no preço especial: ${validationError}`
          });
        }
      }

      area.specialPrices = specialPrices;
      area.markModified('specialPrices'); // Marcar como modificado para garantir que seja salvo
    }

    // Processar FAQs se fornecido
    if (faqs !== undefined) {
      if (!Array.isArray(faqs)) {
        return res.status(400).json({
          success: false,
          message: 'faqs deve ser um array'
        });
      }

      // Validar todos os FAQs
      for (const faq of faqs) {
        if (!faq.question || !faq.answer) {
          return res.status(400).json({
            success: false,
            message: 'Cada FAQ deve ter question e answer'
          });
        }
        if (faq.question.length > 500) {
          return res.status(400).json({
            success: false,
            message: 'Pergunta deve ter no maximo 500 caracteres'
          });
        }
        if (faq.answer.length > 2000) {
          return res.status(400).json({
            success: false,
            message: 'Resposta deve ter no maximo 2000 caracteres'
          });
        }
      }

      area.faqs = faqs;
      area.markModified('faqs'); // Marcar como modificado para garantir que seja salvo
    }

    // Garantir que os campos sejam marcados como modificados
    if (bairro !== undefined) area.markModified('bairro');
    if (nomeCidade !== undefined) area.markModified('nomeCidade');
    if (whatsapp !== undefined) area.markModified('whatsapp');
    if (typeof showWhatsapp === 'boolean') area.markModified('showWhatsapp');

    await area.save();

    // Debug: verificar o que foi salvo
    console.log('Dados salvos:', { 
      bairro: area.bairro, 
      nomeCidade: area.nomeCidade, 
      whatsapp: area.whatsapp, 
      showWhatsapp: area.showWhatsapp,
      faqs: area.faqs 
    });

    res.json({
      success: true,
      message: 'Area atualizada com sucesso',
      data: area
    });
  } catch (error) {
    if (error.status === 400) return res.status(400).json({ success: false, message: error.message });
    if (error.kind === 'ObjectId') {
      return res.status(400).json({
        success: false,
        message: 'ID de area invalido'
      });
    }
    res.status(500).json({
      success: false,
      message: 'Erro ao atualizar area',
      error: error.message
    });
  }
};

// @desc    Deletar area
// @route   DELETE /api/areas/:id
// @access  Private (apenas dono ou admin)
exports.deleteArea = async (req, res) => {
  try {
    const area = await Area.findById(req.params.id);
    
    if (!area) {
      return res.status(404).json({
        success: false,
        message: 'Area nao encontrada'
      });
    }

    // Verifica se o usuario e o dono da area ou admin
    if (area.owner.toString() !== req.user._id.toString() && req.user.role !== 'admin') {
      return res.status(403).json({
        success: false,
        message: 'Voce nao tem permissao para deletar esta area'
      });
    }

    await agenda.withAreaLock(area._id, req.user._id, async (lockedArea, session) => {
      const activeBooking = await Booking.exists({
        area: lockedArea._id, status: { $in: agenda.ACTIVE_STATUSES }
      }).session(session);
      const activeOccupancy = await Occupancy.exists({
        area: lockedArea._id, releasedAt: null
      }).session(session);
      const upcomingVisit = await Visit.exists({
        area: lockedArea._id, cancelledAt: null, end: { $gt: new Date() }
      }).session(session);
      if (upcomingVisit) throw agenda.agendaError(409, 'Cancele as visitas futuras antes de excluir a área.');
      if (activeBooking || activeOccupancy) {
        throw agenda.agendaError(409, 'Nao e possivel deletar uma area com reservas ou ocupacoes ativas');
      }
      await Area.deleteOne({ _id: lockedArea._id }, { session });
    }, { allowAdmin: req.user.role === 'admin' });

    res.json({
      success: true,
      message: 'Area deletada com sucesso'
    });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ success: false, message: error.message });
    if (error.kind === 'ObjectId') {
      return res.status(400).json({
        success: false,
        message: 'ID de area invalido'
      });
    }
    res.status(500).json({
      success: false,
      message: 'Erro ao deletar area',
      error: error.message
    });
  }
};

// @desc    Obter todos os preços especiais de uma área
// @route   GET /api/areas/:areaId/special-prices
// @access  Private (dono da área)
exports.getSpecialPrices = async (req, res) => {
  try {
    const { areaId } = req.params;

    const area = await Area.findById(areaId);
    if (!area) {
      return res.status(404).json({
        success: false,
        message: 'Area nao encontrada'
      });
    }

    // Verificar se o usuário é o dono da área
    if (area.owner.toString() !== req.user._id.toString() && req.user.role !== 'admin') {
      return res.status(403).json({
        success: false,
        message: 'Voce nao tem permissao para acessar esta area'
      });
    }

    // Garantir que os dados sejam convertidos corretamente para JSON
    const specialPrices = (area.specialPrices || []).map(sp => sp.toObject ? sp.toObject() : sp);

    res.json({
      success: true,
      count: specialPrices.length,
      data: specialPrices
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Erro ao buscar precos especiais',
      error: error.message
    });
  }
};

// @desc    Criar um novo preço especial
// @route   POST /api/areas/:areaId/special-prices
// @access  Private (dono da área)
exports.createSpecialPrice = async (req, res) => {
  try {
    const { areaId } = req.params;
    const specialPriceData = req.body;

    const area = await Area.findById(areaId);
    if (!area) {
      return res.status(404).json({
        success: false,
        message: 'Area nao encontrada'
      });
    }

    if (area.owner.toString() !== req.user._id.toString() && req.user.role !== 'admin') {
      return res.status(403).json({
        success: false,
        message: 'Voce nao tem permissao para modificar esta area'
      });
    }

    // Validações
    const validationError = validateSpecialPrice(specialPriceData);
    if (validationError) {
      return res.status(400).json({
        success: false,
        message: validationError
      });
    }

    // Inicializar array se não existir
    if (!area.specialPrices) {
      area.specialPrices = [];
    }

    // Adicionar preço especial
    area.specialPrices.push(specialPriceData);
    area.markModified('specialPrices'); // Marcar como modificado para garantir que seja salvo
    await area.save();

    // Recarregar o documento do banco para garantir dados atualizados
    await area.populate('owner', 'name email');
    const savedArea = await Area.findById(areaId);
    
    // Retornar o último preço adicionado
    const newPrice = savedArea.specialPrices[savedArea.specialPrices.length - 1];

    res.status(201).json({
      success: true,
      message: 'Preco especial criado com sucesso',
      data: newPrice
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Erro ao criar preco especial',
      error: error.message
    });
  }
};

// @desc    Atualizar um preço especial específico
// @route   PUT /api/areas/:areaId/special-prices/:priceId
// @access  Private (dono da área)
exports.updateSpecialPrice = async (req, res) => {
  try {
    const { areaId, priceId } = req.params;
    const updateData = req.body;

    const area = await Area.findById(areaId);
    if (!area) {
      return res.status(404).json({
        success: false,
        message: 'Area nao encontrada'
      });
    }

    if (area.owner.toString() !== req.user._id.toString() && req.user.role !== 'admin') {
      return res.status(403).json({
        success: false,
        message: 'Voce nao tem permissao para modificar esta area'
      });
    }

    // Encontrar o preço especial
    const priceIndex = area.specialPrices.findIndex(
      sp => sp._id.toString() === priceId
    );

    if (priceIndex === -1) {
      return res.status(404).json({
        success: false,
        message: 'Preco especial nao encontrado'
      });
    }

    const existingPrice = area.specialPrices[priceIndex].toObject();

    // Verificar se está tentando alterar data retroativa
    if (existingPrice.type === 'date_range' && existingPrice.endDate) {
      const endDate = new Date(existingPrice.endDate);
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      
      if (endDate < today) {
        // Se o período já passou, não permite alterar datas
        if (updateData.startDate || updateData.endDate) {
          return res.status(400).json({
            success: false,
            message: 'Nao e possivel alterar datas de periodos que ja passaram'
          });
        }
      }
    }

    // Mesclar dados atualizados
    const updatedPrice = {
      ...existingPrice,
      ...updateData
    };

    // Validações
    const validationError = validateSpecialPrice(updatedPrice);
    if (validationError) {
      return res.status(400).json({
        success: false,
        message: validationError
      });
    }

    // Atualizar preço especial
    Object.assign(area.specialPrices[priceIndex], updateData);
    area.markModified('specialPrices'); // Marcar como modificado para garantir que seja salvo
    await area.save();

    // Recarregar o documento do banco para garantir dados atualizados
    const savedArea = await Area.findById(areaId);
    const updatedPriceIndex = savedArea.specialPrices.findIndex(
      sp => sp._id.toString() === priceId
    );

    res.json({
      success: true,
      message: 'Preco especial atualizado com sucesso',
      data: savedArea.specialPrices[updatedPriceIndex]
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Erro ao atualizar preco especial',
      error: error.message
    });
  }
};

// @desc    Excluir um preço especial
// @route   DELETE /api/areas/:areaId/special-prices/:priceId
// @access  Private (dono da área)
exports.deleteSpecialPrice = async (req, res) => {
  try {
    const { areaId, priceId } = req.params;

    const area = await Area.findById(areaId);
    if (!area) {
      return res.status(404).json({
        success: false,
        message: 'Area nao encontrada'
      });
    }

    if (area.owner.toString() !== req.user._id.toString() && req.user.role !== 'admin') {
      return res.status(403).json({
        success: false,
        message: 'Voce nao tem permissao para modificar esta area'
      });
    }

    // Encontrar e remover o preço especial
    const priceIndex = area.specialPrices.findIndex(
      sp => sp._id.toString() === priceId
    );

    if (priceIndex === -1) {
      return res.status(404).json({
        success: false,
        message: 'Preco especial nao encontrado'
      });
    }

    area.specialPrices.splice(priceIndex, 1);
    area.markModified('specialPrices'); // Marcar como modificado para garantir que seja salvo
    await area.save();

    res.json({
      success: true,
      message: 'Preco especial excluido com sucesso'
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Erro ao excluir preco especial',
      error: error.message
    });
  }
};

exports.getAllAreasAdmin = async (req, res) => {
  try {
    const { page = 1, limit = 10, search, approvalStatus, active } = req.query;
    let query = {};

    if (search) {
      query.$or = [
        { name: { $regex: search, $options: 'i' } },
        { description: { $regex: search, $options: 'i' } },
        { address: { $regex: search, $options: 'i' } }
      ];
    }

    if (approvalStatus) {
      query.approvalStatus = approvalStatus;
    }

    if (active !== undefined) {
      query.active = active === 'true';
    }

    const areas = await Area.find(query)
      .populate('owner', 'name email')
      .limit(limit)
      .skip((page - 1) * limit)
      .sort({ createdAt: -1 });

    const total = await Area.countDocuments(query);

    res.json({
      success: true,
      count: areas.length,
      data: areas,
      pagination: {
        currentPage: parseInt(page),
        totalPages: Math.ceil(total / limit),
        totalItems: total,
        itemsPerPage: parseInt(limit)
      }
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Erro ao buscar areas (admin)',
      error: error.message
    });
  }
};

exports.approveArea = async (req, res) => {
  try {
    const area = await Area.findById(req.params.id);

    if (!area) {
      return res.status(404).json({
        success: false,
        message: 'Area nao encontrada'
      });
    }

    area.approvalStatus = 'approved';
    area.active = true;
    await area.save();

    res.json({
      success: true,
      message: 'Area aprovada com sucesso',
      data: area
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Erro ao aprovar area',
      error: error.message
    });
  }
};

exports.rejectArea = async (req, res) => {
  try {
    const area = await Area.findById(req.params.id);

    if (!area) {
      return res.status(404).json({
        success: false,
        message: 'Area nao encontrada'
      });
    }

    area.approvalStatus = 'rejected';
    area.active = false;
    await area.save();

    res.json({
      success: true,
      message: 'Area reprovada com sucesso',
      data: area
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Erro ao reprovar area',
      error: error.message
    });
  }
};

exports.sharePage = async (req, res) => {
  const { id } = req.params;
  if (!/^[a-f0-9]{24}$/i.test(id)) return res.sendStatus(404);
  try {
    const [area, response] = await Promise.all([
      Area.findOne({ _id: id, ...publicArea }).select('name description images shareImageIndex customShareImage'),
      fetch('http://frontend/index.html', { signal: AbortSignal.timeout(2000), redirect: 'error' })
    ]);
    if (!response.ok) return res.sendStatus(503);
    const html = await response.text();
    const origin = (process.env.FRONTEND_URL || 'https://areahub.com.br').split(',')[0].trim();
    const canonical = new URL('/areas/' + id, origin).href;
    const metadata = areaMetadata(area?.toJSON(), canonical);
    for (const header of ['Content-Security-Policy', 'X-Frame-Options', 'X-Content-Type-Options', 'Referrer-Policy']) {
      const value = response.headers.get(header);
      if (value) res.set(header, value);
    }
    res.set('Cache-Control', 'no-store');
    return res.status(area ? 200 : 404).type('html').send(html.replace('</head>', () => metadata + '\n</head>'));
  } catch (error) {
    console.error('Falha na prévia pública da área:', error.name);
    return res.sendStatus(503);
  }
};
