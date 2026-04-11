const express = require('express');
const { body, validationResult } = require('express-validator');
const { db } = require('../config/firebase');
const {
  collection, doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc, query, where, serverTimestamp
} = require('firebase/firestore');
const { adminAuth } = require('../middleware/auth');

const router = express.Router();

// Create election
router.post('/elections', [
  body('title').trim().isLength({ min: 1 }),
  body('description').trim().isLength({ min: 1 }),
  body('startDate').isISO8601(),
  body('endDate').isISO8601(),
  body('candidates').isArray({ min: 2 })
], adminAuth, async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });

    const { title, description, startDate, endDate, candidates } = req.body;

    if (new Date(startDate) < new Date()) {
      return res.status(400).json({ message: 'Start date cannot be in the past' });
    }
    if (new Date(startDate) >= new Date(endDate)) {
      return res.status(400).json({ message: 'End date must be after start date' });
    }

    const electionId = `election_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;

    const electionData = {
      id: electionId,
      title,
      description,
      startDate: new Date(startDate).toISOString(),
      endDate: new Date(endDate).toISOString(),
      candidates: candidates.map((c, i) => {
        if (!c.name || c.name.trim().length < 4) {
          throw new Error('Each candidate name must be at least 4 characters');
        }
        return {
          _id: `candidate_${Date.now()}_${i}`,
          name: c.name,
          description: c.description || '',
          imageUrl: c.imageUrl || '',
          voteCount: 0
        };
      }),
      createdBy: req.user._id,
      status: 'active',
      totalVotes: 0,
      createdAt: new Date().toISOString()
    };

    await setDoc(doc(db, 'elections', electionId), electionData);
    res.status(201).json({ message: 'Election created successfully', election: electionData });
  } catch (error) {
    console.error('Create election error:', error);
    res.status(500).json({ message: 'Server error creating election' });
  }
});

// Get all elections (admin)
router.get('/elections', adminAuth, async (req, res) => {
  try {
    const snap = await getDocs(collection(db, 'elections'));
    const elections = snap.docs.map(d => ({ ...d.data(), _id: d.id }));
    elections.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    res.json(elections);
  } catch (error) {
    console.error('Get admin elections error:', error);
    res.status(500).json({ message: 'Server error fetching elections' });
  }
});

// Update election
router.put('/elections/:id', adminAuth, async (req, res) => {
  try {
    const electionSnap = await getDoc(doc(db, 'elections', req.params.id));
    if (!electionSnap.exists()) return res.status(404).json({ message: 'Election not found' });

    const election = electionSnap.data();
    if (election.totalVotes > 0) {
      return res.status(400).json({ message: 'Cannot update election after voting has started' });
    }

    const updates = { ...req.body };
    if (updates.startDate) updates.startDate = new Date(updates.startDate).toISOString();
    if (updates.endDate) updates.endDate = new Date(updates.endDate).toISOString();

    await updateDoc(doc(db, 'elections', req.params.id), updates);
    const updated = await getDoc(doc(db, 'elections', req.params.id));
    res.json({ message: 'Election updated successfully', election: { ...updated.data(), _id: updated.id } });
  } catch (error) {
    console.error('Update election error:', error);
    res.status(500).json({ message: 'Server error updating election' });
  }
});

// Delete election
router.delete('/elections/:id', adminAuth, async (req, res) => {
  try {
    const electionSnap = await getDoc(doc(db, 'elections', req.params.id));
    if (!electionSnap.exists()) return res.status(404).json({ message: 'Election not found' });

    // Delete related votes and vote records
    const votesQ = query(collection(db, 'votes'), where('electionId', '==', req.params.id));
    const votesSnap = await getDocs(votesQ);
    for (const v of votesSnap.docs) await deleteDoc(doc(db, 'votes', v.id));

    const recordsQ = query(collection(db, 'voteRecords'), where('electionId', '==', req.params.id));
    const recordsSnap = await getDocs(recordsQ);
    for (const r of recordsSnap.docs) await deleteDoc(doc(db, 'voteRecords', r.id));

    await deleteDoc(doc(db, 'elections', req.params.id));
    res.json({ message: 'Election deleted successfully' });
  } catch (error) {
    console.error('Delete election error:', error);
    res.status(500).json({ message: 'Server error deleting election' });
  }
});

// Election analytics
router.get('/elections/:id/analytics', adminAuth, async (req, res) => {
  try {
    const electionSnap = await getDoc(doc(db, 'elections', req.params.id));
    if (!electionSnap.exists()) return res.status(404).json({ message: 'Election not found' });
    const election = electionSnap.data();

    const usersQ = query(collection(db, 'users'), where('role', '==', 'voter'), where('isActive', '==', true));
    const usersSnap = await getDocs(usersQ);
    const totalUsers = usersSnap.size;

    const recordsQ = query(collection(db, 'voteRecords'), where('electionId', '==', req.params.id));
    const recordsSnap = await getDocs(recordsQ);
    const totalVoters = recordsSnap.size;

    res.json({
      electionId: req.params.id,
      title: election.title,
      totalVotes: election.totalVotes || 0,
      totalUsers,
      totalVoters,
      turnoutPercentage: totalUsers > 0 ? ((totalVoters / totalUsers) * 100).toFixed(2) : 0,
      candidateResults: (election.candidates || []).map(c => ({
        name: c.name,
        votes: c.voteCount || 0,
        percentage: election.totalVotes > 0
          ? ((c.voteCount || 0) / election.totalVotes * 100).toFixed(2) : 0
      }))
    });
  } catch (error) {
    console.error('Get analytics error:', error);
    res.status(500).json({ message: 'Server error fetching analytics' });
  }
});

// Get all users
router.get('/users', adminAuth, async (req, res) => {
  try {
    const q = query(collection(db, 'users'), where('role', '==', 'voter'));
    const snap = await getDocs(q);
    const users = snap.docs.map(d => {
      const { password, ...u } = d.data();
      return { ...u, _id: d.id };
    });
    res.json(users);
  } catch (error) {
    console.error('Get users error:', error);
    res.status(500).json({ message: 'Server error fetching users' });
  }
});

// Toggle user status
router.patch('/users/:id/toggle-status', adminAuth, async (req, res) => {
  try {
    const userSnap = await getDoc(doc(db, 'users', req.params.id));
    if (!userSnap.exists()) return res.status(404).json({ message: 'User not found' });

    const user = userSnap.data();
    await updateDoc(doc(db, 'users', req.params.id), { isActive: !user.isActive });

    res.json({ message: `User ${!user.isActive ? 'activated' : 'deactivated'} successfully` });
  } catch (error) {
    console.error('Toggle user status error:', error);
    res.status(500).json({ message: 'Server error updating user status' });
  }
});

module.exports = router;
