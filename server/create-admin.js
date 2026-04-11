const bcrypt = require('bcryptjs');
const { db } = require('./config/firebase');
const { collection, getDocs, setDoc, doc, query, where } = require('firebase/firestore');
require('dotenv').config();

const createAdmin = async () => {
  try {
    const email = 'akhilnayak509321@gmail.com';
    const q = query(collection(db, 'users'), where('email', '==', email));
    const snap = await getDocs(q);

    if (!snap.empty) {
      console.log('Admin already exists.');
      console.log('Email: akhilnayak509321@gmail.com');
      process.exit(0);
    }

    const hashedPassword = await bcrypt.hash('Akhil5093@', 12);
    const userId = `user_admin_${Date.now()}`;

    await setDoc(doc(db, 'users', userId), {
      id: userId,
      email,
      password: hashedPassword,
      firstName: 'Akhil',
      lastName: 'Nayak',
      studentId: 'ADMIN001',
      role: 'admin',
      isVerified: true,
      isActive: true,
      createdAt: new Date().toISOString()
    });

    console.log('✅ Admin created!');
    console.log('Email: akhilnayak509321@gmail.com');
    process.exit(0);
  } catch (error) {
    console.error('Error:', error.message);
    process.exit(1);
  }
};

createAdmin();
