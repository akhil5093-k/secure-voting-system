const jwt = require('jsonwebtoken');
const { db } = require('../config/firebase');
const { doc, getDoc } = require('firebase/firestore');

const auth = async (req, res, next) => {
  try {
    const token = req.header('Authorization')?.replace('Bearer ', '');
    if (!token) return res.status(401).json({ message: 'No token, authorization denied' });

    const decoded = jwt.verify(token, process.env.JWT_SECRET);

    const userRef = doc(db, 'users', decoded.userId);
    const userSnap = await getDoc(userRef);

    if (!userSnap.exists() || !userSnap.data().isActive) {
      return res.status(401).json({ message: 'Token is not valid' });
    }

    const userData = userSnap.data();
    const { password, ...user } = userData;
    req.user = { ...user, _id: userSnap.id };
    next();
  } catch (error) {
    console.error('Auth middleware error:', error);
    res.status(401).json({ message: 'Token is not valid' });
  }
};

const adminAuth = async (req, res, next) => {
  await auth(req, res, () => {
    if (req.user.role !== 'admin') {
      return res.status(403).json({ message: 'Admin access required' });
    }
    next();
  });
};

const generateTokens = (userId) => {
  const accessToken = jwt.sign({ userId }, process.env.JWT_SECRET, { expiresIn: '15m' });
  const refreshToken = jwt.sign({ userId }, process.env.JWT_REFRESH_SECRET, { expiresIn: '7d' });
  return { accessToken, refreshToken };
};

module.exports = { auth, adminAuth, generateTokens };
