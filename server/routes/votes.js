const express = require('express');
const { body, validationResult } = require('express-validator');
const crypto = require('crypto');
const { db } = require('../config/firebase');
const {
  collection, doc, getDoc, getDocs, setDoc, updateDoc, query, where, serverTimestamp
} = require('firebase/firestore');
const { auth } = require('../middleware/auth');
const { sendVoteConfirmation } = require('../utils/email');

const router = express.Router();

const createVoterHash = (userId, electionId, salt) =>
  crypto.createHash('sha256').update(userId + electionId + salt).digest('hex');

const encryptVote = (candidateId, key) => {
  const keyBuffer = Buffer.from(key.padEnd(32, '0').substring(0, 32));
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv('aes-256-cbc', keyBuffer, iv);
  let encrypted = cipher.update(candidateId, 'utf8', 'hex');
  encrypted += cipher.final('hex');
  return iv.toString('hex') + ':' + encrypted;
};

// Cast vote
router.post('/', [
  body('electionId').notEmpty(),
  body('candidateId').notEmpty(),
  body('otp').isLength({ min: 6, max: 6 })
], auth, async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });

    const { electionId, candidateId, otp } = req.body;

    // Get fresh user data
    const userSnap = await getDoc(doc(db, 'users', req.user._id));
    if (!userSnap.exists()) return res.status(401).json({ message: 'User not found' });
    const user = { ...userSnap.data(), _id: userSnap.id };

    // Verify OTP
    const isDev = process.env.NODE_ENV === 'development' && otp === '123456';
    if (!isDev) {
      if (!user.otpCode || !user.otpExpires) {
        return res.status(400).json({ message: 'No valid OTP found. Please request a new OTP.' });
      }
      if (new Date(user.otpExpires) < new Date()) {
        return res.status(400).json({ message: 'OTP has expired. Please request a new one.' });
      }
      if (user.otpCode !== otp) {
        return res.status(400).json({ message: 'Invalid OTP' });
      }
    }

    // Get election
    const electionSnap = await getDoc(doc(db, 'elections', electionId));
    if (!electionSnap.exists()) return res.status(404).json({ message: 'Election not found' });
    const election = { ...electionSnap.data(), _id: electionSnap.id };

    // Check election is active
    const now = new Date();
    if (new Date(election.startDate) > now || new Date(election.endDate) < now) {
      return res.status(400).json({ message: 'Election is not active' });
    }

    // Check candidate exists
    const candidate = (election.candidates || []).find(c => c._id === candidateId);
    if (!candidate) return res.status(400).json({ message: 'Candidate not found' });

    // Check already voted
    const voteRecordQuery = query(
      collection(db, 'voteRecords'),
      where('userId', '==', req.user._id),
      where('electionId', '==', electionId)
    );
    const existingVote = await getDocs(voteRecordQuery);
    if (!existingVote.empty) return res.status(400).json({ message: 'You have already voted in this election' });

    // Create anonymous vote
    const salt = crypto.randomBytes(32).toString('hex');
    const voterHash = createVoterHash(req.user._id, electionId, salt);
    const encryptedVote = encryptVote(candidateId, process.env.ENCRYPTION_KEY);
    const verificationHash = crypto.createHash('sha256')
      .update(voterHash + encryptedVote + Date.now()).digest('hex');
    const ipAddress = req.ip || 'unknown';

    const voteId = `vote_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    await setDoc(doc(db, 'votes', voteId), {
      electionId, voterHash, encryptedVote, verificationHash, ipAddress,
      timestamp: new Date().toISOString()
    });

    // Save vote record
    const recordId = `record_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    await setDoc(doc(db, 'voteRecords', recordId), {
      userId: req.user._id,
      electionId,
      votedAt: new Date().toISOString()
    });

    // Update candidate vote count
    const updatedCandidates = election.candidates.map(c =>
      c._id === candidateId ? { ...c, voteCount: (c.voteCount || 0) + 1 } : c
    );
    await updateDoc(doc(db, 'elections', electionId), {
      candidates: updatedCandidates,
      totalVotes: (election.totalVotes || 0) + 1
    });

    // Clear OTP
    await updateDoc(doc(db, 'users', req.user._id), {
      otpCode: null, otpExpires: null, otpVerified: false
    });

    await sendVoteConfirmation(user.email, election.title);

    res.json({ message: 'Vote cast successfully', verificationHash, timestamp: new Date() });
  } catch (error) {
    console.error('Vote casting error:', error);
    res.status(500).json({ message: 'Server error casting vote' });
  }
});

// Vote history
router.get('/history', auth, async (req, res) => {
  try {
    const q = query(collection(db, 'voteRecords'), where('userId', '==', req.user._id));
    const snap = await getDocs(q);

    const history = [];
    for (const record of snap.docs) {
      const r = record.data();
      const electionSnap = await getDoc(doc(db, 'elections', r.electionId));
      if (electionSnap.exists()) {
        const e = electionSnap.data();
        history.push({
          electionTitle: e.title,
          electionDescription: e.description,
          votedAt: r.votedAt,
          electionEndDate: e.endDate,
          electionId: r.electionId
        });
      }
    }

    history.sort((a, b) => new Date(b.votedAt) - new Date(a.votedAt));
    res.json(history);
  } catch (error) {
    console.error('Vote history error:', error);
    res.status(500).json({ message: 'Server error fetching vote history' });
  }
});

module.exports = router;
