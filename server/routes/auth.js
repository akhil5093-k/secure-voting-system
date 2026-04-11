const express = require('express');
const { body, validationResult } = require('express-validator');
const bcrypt = require('bcryptjs');
const { db } = require('../config/firebase');
const {
  collection, doc, getDoc, getDocs, setDoc, updateDoc, query, where, serverTimestamp
} = require('firebase/firestore');
const { auth, generateTokens } = require('../middleware/auth');
const { sendOTP } = require('../utils/email');

const router = express.Router();

// Register
router.post('/register', [
  body('email').isEmail().normalizeEmail(),
  body('password').isLength({ min: 6 }),
  body('firstName').trim().isLength({ min: 1 }),
  body('lastName').trim().isLength({ min: 1 }),
  body('studentId').trim().isLength({ min: 1 })
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });

    const { email, password, firstName, lastName, studentId } = req.body;
    const normalizedEmail = email.toLowerCase().trim();

    // Check existing user
    const emailQuery = query(collection(db, 'users'), where('email', '==', normalizedEmail));
    const emailSnap = await getDocs(emailQuery);
    if (!emailSnap.empty) return res.status(400).json({ message: 'User with this email already exists' });

    const studentQuery = query(collection(db, 'users'), where('studentId', '==', studentId.trim()));
    const studentSnap = await getDocs(studentQuery);
    if (!studentSnap.empty) return res.status(400).json({ message: 'User with this student ID already exists' });

    const salt = await bcrypt.genSalt(12);
    const hashedPassword = await bcrypt.hash(password, salt);
    const userId = `user_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;

    await setDoc(doc(db, 'users', userId), {
      id: userId,
      email: normalizedEmail,
      password: hashedPassword,
      firstName: firstName.trim(),
      lastName: lastName.trim(),
      studentId: studentId.trim(),
      role: 'voter',
      isActive: true,
      isVerified: false,
      createdAt: serverTimestamp()
    });

    const { accessToken, refreshToken } = generateTokens(userId);
    res.status(201).json({
      message: 'User registered successfully',
      user: { id: userId, email: normalizedEmail, firstName, lastName, studentId, role: 'voter' },
      accessToken,
      refreshToken
    });
  } catch (error) {
    console.error('Registration error:', error);
    res.status(500).json({ message: 'Server error during registration' });
  }
});

// Login
router.post('/login', [
  body('email').isEmail().normalizeEmail(),
  body('password').exists()
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });

    const { email, password } = req.body;
    console.log(`🔐 Login attempt: ${email}`);

    const q = query(collection(db, 'users'), where('email', '==', email.toLowerCase().trim()));
    const snap = await getDocs(q);

    if (snap.empty) return res.status(400).json({ message: 'Invalid credentials' });

    const userDoc = snap.docs[0];
    const user = { ...userDoc.data(), _id: userDoc.id };

    if (!user.isActive) return res.status(400).json({ message: 'Invalid credentials' });

    const isMatch = await bcrypt.compare(password, user.password);
    if (!isMatch) return res.status(400).json({ message: 'Invalid credentials' });

    await updateDoc(doc(db, 'users', userDoc.id), { lastLogin: serverTimestamp() });

    const { accessToken, refreshToken } = generateTokens(userDoc.id);
    const { password: _, ...safeUser } = user;

    console.log(`✅ Login successful: ${email}`);
    res.json({ message: 'Login successful', user: safeUser, accessToken, refreshToken });
  } catch (error) {
    console.error('Login error:', error);
    res.status(500).json({ message: 'Server error during login' });
  }
});

// Generate OTP
router.post('/generate-otp', auth, async (req, res) => {
  try {
    const userRef = doc(db, 'users', req.user._id);
    const userSnap = await getDoc(userRef);
    if (!userSnap.exists()) return res.status(401).json({ message: 'User not found' });

    const user = userSnap.data();
    const otp = Math.floor(100000 + Math.random() * 900000).toString();
    const otpExpires = new Date(Date.now() + 10 * 60 * 1000);

    await updateDoc(userRef, { otpCode: otp, otpExpires: otpExpires.toISOString(), otpVerified: false });

    console.log(`💡 OTP for ${user.email}: ${otp}`);

    try {
      const sent = await sendOTP(user.email, otp);
      if (sent) return res.json({ message: `OTP sent to ${user.email}`, success: true });
    } catch (e) {
      console.error('Email error:', e);
    }

    res.json({ message: `OTP generated. Check server console: ${otp} or use bypass: 123456`, success: true });
  } catch (error) {
    console.error('OTP generation error:', error);
    res.status(500).json({ message: 'Server error generating OTP' });
  }
});

// Verify OTP
router.post('/verify-otp', [
  body('otp').isLength({ min: 6, max: 6 })
], auth, async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ message: 'Invalid OTP format' });

    const { otp } = req.body;
    const userRef = doc(db, 'users', req.user._id);
    const userSnap = await getDoc(userRef);
    if (!userSnap.exists()) return res.status(401).json({ message: 'User not found' });

    const user = userSnap.data();

    // Dev bypass
    if (process.env.NODE_ENV === 'development' && otp === '123456') {
      await updateDoc(userRef, { otpVerified: true });
      return res.json({ message: 'OTP verified successfully', verified: true });
    }

    if (!user.otpCode || !user.otpExpires) {
      return res.status(400).json({ message: 'No OTP generated. Please request a new OTP.' });
    }

    if (new Date(user.otpExpires) < new Date()) {
      await updateDoc(userRef, { otpCode: null, otpExpires: null, otpVerified: false });
      return res.status(400).json({ message: 'OTP expired. Please request a new OTP.' });
    }

    if (otp.toString().trim() !== user.otpCode.toString().trim()) {
      return res.status(400).json({ message: 'Invalid OTP. Please check and try again.' });
    }

    await updateDoc(userRef, { otpVerified: true, otpCode: null, otpExpires: null });
    res.json({ message: 'OTP verified successfully', verified: true });
  } catch (error) {
    console.error('OTP verification error:', error);
    res.status(500).json({ message: 'Server error verifying OTP' });
  }
});

// Get current user
router.get('/me', auth, (req, res) => {
  res.json({ user: req.user });
});

module.exports = router;
