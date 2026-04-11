const express = require('express');
const { db } = require('../config/firebase');
const {
  collection, doc, getDoc, getDocs, query, where, orderBy
} = require('firebase/firestore');
const { auth } = require('../middleware/auth');

const router = express.Router();

const getElectionStatus = (election) => {
  const now = new Date();
  if (election.status === 'cancelled') return 'cancelled';
  if (election.status === 'draft') return 'draft';
  const start = new Date(election.startDate);
  const end = new Date(election.endDate);
  if (now < start) return 'upcoming';
  if (now > end) return 'completed';
  return 'active';
};

const hasUserVoted = async (userId, electionId) => {
  const q = query(
    collection(db, 'voteRecords'),
    where('userId', '==', userId),
    where('electionId', '==', electionId)
  );
  const snap = await getDocs(q);
  return !snap.empty;
};

// Get all elections
router.get('/all', auth, async (req, res) => {
  try {
    const snap = await getDocs(collection(db, 'elections'));
    const elections = await Promise.all(snap.docs.map(async (d) => {
      const e = { ...d.data(), _id: d.id };
      const voted = await hasUserVoted(req.user._id, d.id);
      return { ...e, hasVoted: voted, currentStatus: getElectionStatus(e) };
    }));
    elections.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    res.json(elections);
  } catch (error) {
    console.error('Get all elections error:', error);
    res.status(500).json({ message: 'Server error fetching elections' });
  }
});

// Get active elections
router.get('/', auth, async (req, res) => {
  try {
    const q = query(collection(db, 'elections'), where('status', '==', 'active'));
    const snap = await getDocs(q);
    const now = new Date();

    const elections = await Promise.all(snap.docs.map(async (d) => {
      const e = { ...d.data(), _id: d.id };
      const start = new Date(e.startDate);
      const end = new Date(e.endDate);
      if (now < start || now > end) return null;
      const voted = await hasUserVoted(req.user._id, d.id);
      return { ...e, hasVoted: voted, currentStatus: 'active', isCurrentlyActive: true };
    }));

    res.json(elections.filter(Boolean));
  } catch (error) {
    console.error('Get elections error:', error);
    res.status(500).json({ message: 'Server error fetching elections' });
  }
});

// Get election by ID
router.get('/:id', auth, async (req, res) => {
  try {
    const electionSnap = await getDoc(doc(db, 'elections', req.params.id));
    if (!electionSnap.exists()) return res.status(404).json({ message: 'Election not found' });

    const election = { ...electionSnap.data(), _id: electionSnap.id };
    const voted = await hasUserVoted(req.user._id, req.params.id);

    res.json({ ...election, hasVoted: voted, currentStatus: getElectionStatus(election) });
  } catch (error) {
    console.error('Get election error:', error);
    res.status(500).json({ message: 'Server error fetching election' });
  }
});

// Get election results
router.get('/:id/results', auth, async (req, res) => {
  try {
    const electionSnap = await getDoc(doc(db, 'elections', req.params.id));
    if (!electionSnap.exists()) return res.status(404).json({ message: 'Election not found' });

    const election = { ...electionSnap.data(), _id: electionSnap.id };
    const now = new Date();

    if (new Date(election.endDate) > now && req.user.role !== 'admin') {
      return res.status(403).json({ message: 'Results not available until election ends' });
    }

    res.json({
      electionId: election._id,
      title: election.title,
      totalVotes: election.totalVotes || 0,
      candidates: (election.candidates || []).map(c => ({
        _id: c._id,
        name: c.name,
        voteCount: c.voteCount || 0,
        percentage: election.totalVotes > 0
          ? ((c.voteCount || 0) / election.totalVotes * 100).toFixed(2)
          : 0
      })),
      status: getElectionStatus(election),
      endDate: election.endDate
    });
  } catch (error) {
    console.error('Get results error:', error);
    res.status(500).json({ message: 'Server error fetching results' });
  }
});

module.exports = router;
