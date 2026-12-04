const mongoose = require('mongoose');
const seedAdmin = require('./seedAdmin');

const connectDB = async () => {
  try {
    const conn = await mongoose.connect(process.env.MONGODB_URI);
    console.log(`MongoDB conectado: ${conn.connection.host}`);
    
    // Criar admin inicial após conectar ao banco
    await seedAdmin();
  } catch (error) {
    console.error('Erro ao conectar ao MongoDB:', error.name);
    process.exit(1);
  }
};

module.exports = connectDB;
