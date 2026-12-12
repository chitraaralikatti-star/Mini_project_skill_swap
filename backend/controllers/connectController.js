import User from '../models/User.js';
import Skill from '../models/Skill.js';
import ConnectionRequest from '../models/ConnectionRequest.js';
import Connection from '../models/Connection.js';
import StudyGroup from '../models/StudyGroup.js';
import Notification from '../models/Notification.js';
import VideoRoom from '../models/VideoRoom.js';
import MeetingParticipant from '../models/MeetingParticipant.js';
import { emitToUser, emitToGroup, emitToRoom, isUserOnline } from '../utils/socketService.js';

// Safe helper to escape regex input
const escapeRegex = (str) => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Helper to calculate complementary skills between two students
const getComplementarySkills = (userAOffers = [], userAWants = [], userBOffers = [], userBWants = []) => {
  const normAOffers = userAOffers.map((s) => s.toLowerCase().trim());
  const normAWants = userAWants.map((s) => s.toLowerCase().trim());
  const normBOffers = userBOffers.map((s) => s.toLowerCase().trim());
  const normBWants = userBWants.map((s) => s.toLowerCase().trim());

  // Skills User A offers that User B wants
  const aTeachesWhatBWants = userAOffers.filter((s) =>
    normBWants.some((w) => w.includes(s.toLowerCase().trim()) || s.toLowerCase().trim().includes(w))
  );

  // Skills User B offers that User A wants
  const bTeachesWhatAWants = userBOffers.filter((s) =>
    normAWants.some((w) => w.includes(s.toLowerCase().trim()) || s.toLowerCase().trim().includes(w))
  );

  const isComplementary = aTeachesWhatBWants.length > 0 && bTeachesWhatAWants.length > 0;

  return {
    isComplementary,
    aTeachesWhatBWants,
    bTeachesWhatAWants,
  };
};

// Helper to load skills for a user across both current ('user', 'teaching'/'learning')
// and earlier ('userId', 'offered'/'wanted') Skill document shapes
async function loadUserSkillDocs(userId) {
  if (!userId) return [];
  const uidStr = userId.toString();
  return Skill.collection
    .find({
      isActive: { $ne: false },
      $or: [{ user: userId }, { userId }, { userId: uidStr }],
    })
    .toArray();
}

function extractOfferedAndWanted(userDoc = {}, skillDocs = []) {
  const offeredFromDocs = skillDocs
    .filter((s) => ['teaching', 'teach', 'offered'].includes((s.type || '').toLowerCase()))
    .map((s) => s.name)
    .filter(Boolean);
  const wantedFromDocs = skillDocs
    .filter((s) => ['learning', 'learn', 'wanted'].includes((s.type || '').toLowerCase()))
    .map((s) => s.name)
    .filter(Boolean);

  const offered = Array.from(
    new Set([...(userDoc.skillsOffered || []), ...offeredFromDocs].filter(Boolean))
  );
  const wanted = Array.from(
    new Set(
      [
        ...(userDoc.skillsWanted || []),
        ...(userDoc.learningInterests || []),
        ...wantedFromDocs,
      ].filter(Boolean)
    )
  );
  return { offered, wanted };
}

// =====================================================================
// 1. SEARCH STUDENTS (Email or Name query)
// =====================================================================
export const searchStudents = async (req, res) => {
  try {
    const rawQuery = (req.query.search || req.query.email || req.query.q || '').trim();

    if (!rawQuery) {
      return res.status(400).json({
        success: false,
        emptyQuery: true,
        message: 'Enter a student name or college email to search.',
      });
    }

    const safeRegex = new RegExp(escapeRegex(rawQuery), 'i');

    const [totalEligibleStudents, matchedUsers, currentUserSkills] = await Promise.all([
      User.countDocuments({
        _id: { $ne: req.user._id },
        isActive: { $ne: false },
      }),
      User.find({
        _id: { $ne: req.user._id },
        isActive: { $ne: false },
        $or: [{ email: safeRegex }, { fullName: safeRegex }, { name: safeRegex }],
      })
        .select(
          'fullName name email department currentSemester semester collegeName college bio avatar isOnline lastSeen skillsOffered skillsWanted learningInterests availability'
        )
        .limit(20)
        .lean(),
      loadUserSkillDocs(req.user._id),
    ]);

    const { offered: myOffered, wanted: myWanted } = extractOfferedAndWanted(
      req.user,
      currentUserSkills
    );

    // Enrich each matched student with connection status & complementary skills
    const enrichedResults = await Promise.all(
      matchedUsers.map(async (student) => {
        const studentSkills = await loadUserSkillDocs(student._id);
        const { offered: theirOffered, wanted: theirWanted } = extractOfferedAndWanted(
          student,
          studentSkills
        );

        // Check connection status
        const isConnected = await Connection.areConnected(req.user._id, student._id);

        let connectionStatus = 'none';
        let pendingRequestId = null;

        if (isConnected) {
          connectionStatus = 'connected';
        } else {
          // Check for pending request
          const pendingRequest = await ConnectionRequest.findOne({
            $or: [
              { sender: req.user._id, recipient: student._id, status: 'pending' },
              { sender: student._id, recipient: req.user._id, status: 'pending' },
            ],
          }).lean();

          if (pendingRequest) {
            pendingRequestId = pendingRequest._id;
            connectionStatus =
              pendingRequest.sender.toString() === req.user._id.toString()
                ? 'pending_outgoing'
                : 'pending_incoming';
          }
        }

        // Determine Dual-Role capabilities
        const canTeach = theirOffered.length > 0;
        const canLearn = theirWanted.length > 0;
        const isDualRole = canTeach && canLearn;

        // Compute complementary match
        const comp = getComplementarySkills(myOffered, myWanted, theirOffered, theirWanted);
        const resolvedName = (student.fullName || student.name || 'Student').trim();

        return {
          ...student,
          fullName: resolvedName,
          name: resolvedName,
          collegeName: student.collegeName || student.college || '',
          currentSemester: student.currentSemester || student.semester || '',
          profileImage: student.avatar || null,
          isOnline: isUserOnline(student._id) || Boolean(student.isOnline),
          skillsOffered: theirOffered,
          skillsWanted: theirWanted,
          skillsToTeach: theirOffered,
          skillsToLearn: theirWanted,
          canTeach,
          canLearn,
          isDualRole,
          connectionStatus,
          pendingRequestId,
          hasComplementaryMatch: comp.isComplementary,
          matchedExchange: comp,
        };
      })
    );

    res.status(200).json({
      success: true,
      count: enrichedResults.length,
      totalEligibleStudents,
      noRegisteredStudents: totalEligibleStudents === 0,
      students: enrichedResults,
    });
  } catch (error) {
    console.error('[Connect API] Search Students Error:', error);
    res.status(500).json({
      success: false,
      message: 'Unable to load students. Please try again.',
      error: error.message,
    });
  }
};

// =====================================================================
// 2. SEND CONNECTION REQUEST
// =====================================================================
export const sendConnectionRequest = async (req, res) => {
  try {
    const { recipientId, recipientEmail, note } = req.body;

    let targetUser = null;
    if (recipientId) {
      targetUser = await User.findById(recipientId).select('fullName name email isActive');
    } else if (recipientEmail) {
      targetUser = await User.findOne({ email: recipientEmail.toLowerCase().trim() }).select(
        'fullName name email isActive'
      );
    }

    if (!targetUser || targetUser.isActive === false) {
      return res.status(404).json({
        success: false,
        message: 'Recipient student not found.',
      });
    }

    // Prevent self-connection
    if (targetUser._id.toString() === req.user._id.toString()) {
      return res.status(400).json({
        success: false,
        message: 'You cannot send a connection request to yourself.',
      });
    }

    // Check if already connected
    const alreadyConnected = await Connection.areConnected(req.user._id, targetUser._id);
    if (alreadyConnected) {
      return res.status(400).json({
        success: false,
        message: 'You are already connected with this student.',
      });
    }

    // Check if pending request exists in either direction
    const existingOutgoing = await ConnectionRequest.findOne({
      sender: req.user._id,
      recipient: targetUser._id,
      status: 'pending',
    });

    if (existingOutgoing) {
      return res.status(400).json({
        success: false,
        message: 'A pending connection request has already been sent to this student.',
      });
    }

    const existingIncoming = await ConnectionRequest.findOne({
      sender: targetUser._id,
      recipient: req.user._id,
      status: 'pending',
    });

    if (existingIncoming) {
      return res.status(400).json({
        success: false,
        message:
          'This student has already sent you a connection request. Please accept it from your Incoming Requests.',
      });
    }

    // Create ConnectionRequest
    const newRequest = await ConnectionRequest.create({
      sender: req.user._id,
      recipient: targetUser._id,
      note: note ? note.trim().slice(0, 300) : '',
      status: 'pending',
    });

    // Notify recipient
    try {
      const notif = await Notification.create({
        recipient: targetUser._id,
        sender: req.user._id,
        type: 'request_received',
        title: 'New SkillSwap Connection Request 🤝',
        message: `${req.user.fullName} sent you a connection request.`,
        link: '/connect',
        metadata: { connectionRequestId: newRequest._id },
      });
      emitToUser(targetUser._id, 'notification:new', notif);
    } catch (notifErr) {
      console.warn('[Connect API] Non-fatal notification error:', notifErr.message);
    }

    res.status(201).json({
      success: true,
      message: `Connection request sent to ${targetUser.fullName || targetUser.name || 'student'}!`,
      request: newRequest,
    });
  } catch (error) {
    console.error('[Connect API] Send Request Error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to send connection request.',
      error: error.message,
    });
  }
};

// =====================================================================
// 3. GET INCOMING REQUESTS
// =====================================================================
export const getIncomingRequests = async (req, res) => {
  try {
    const requests = await ConnectionRequest.find({
      recipient: req.user._id,
      status: 'pending',
    })
      .populate(
        'sender',
        'fullName email department currentSemester collegeName bio avatar skillsOffered skillsWanted availability'
      )
      .sort({ createdAt: -1 })
      .lean();

    // Query skills of current user to compute complementary skills
    const currentUserSkills = await Skill.find({ user: req.user._id }).lean();
    const myOffered = [
      ...(req.user.skillsOffered || []),
      ...currentUserSkills.filter((s) => s.type === 'teaching' || s.type === 'teach').map((s) => s.name),
    ];
    const myWanted = [
      ...(req.user.skillsWanted || []),
      ...currentUserSkills.filter((s) => s.type === 'learning' || s.type === 'learn').map((s) => s.name),
    ];

    const enriched = await Promise.all(
      requests.map(async (r) => {
        if (!r.sender) return r;
        const senderSkills = await Skill.find({ user: r.sender._id }).lean();
        const theirOffered = Array.from(
          new Set([
            ...(r.sender.skillsOffered || []),
            ...senderSkills.filter((s) => s.type === 'teaching' || s.type === 'teach').map((s) => s.name),
          ])
        );
        const theirWanted = Array.from(
          new Set([
            ...(r.sender.skillsWanted || []),
            ...senderSkills.filter((s) => s.type === 'learning' || s.type === 'learn').map((s) => s.name),
          ])
        );

        const comp = getComplementarySkills(myOffered, myWanted, theirOffered, theirWanted);

        return {
          ...r,
          sender: {
            ...r.sender,
            skillsOffered: theirOffered,
            skillsWanted: theirWanted,
            canTeach: theirOffered.length > 0,
            canLearn: theirWanted.length > 0,
            isDualRole: theirOffered.length > 0 && theirWanted.length > 0,
            hasComplementaryMatch: comp.isComplementary,
            matchedExchange: comp,
          },
        };
      })
    );

    res.status(200).json({
      success: true,
      count: enriched.length,
      requests: enriched,
    });
  } catch (error) {
    console.error('[Connect API] Incoming Requests Error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch incoming connection requests.',
    });
  }
};

// =====================================================================
// 4. GET OUTGOING REQUESTS
// =====================================================================
export const getOutgoingRequests = async (req, res) => {
  try {
    const requests = await ConnectionRequest.find({
      sender: req.user._id,
      status: 'pending',
    })
      .populate(
        'recipient',
        'fullName email department currentSemester collegeName bio avatar skillsOffered skillsWanted'
      )
      .sort({ createdAt: -1 })
      .lean();

    res.status(200).json({
      success: true,
      count: requests.length,
      requests,
    });
  } catch (error) {
    console.error('[Connect API] Outgoing Requests Error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch outgoing connection requests.',
    });
  }
};

// =====================================================================
// 5. ACCEPT CONNECTION REQUEST
// =====================================================================
export const acceptConnectionRequest = async (req, res) => {
  try {
    const { id } = req.params;

    const request = await ConnectionRequest.findById(id).populate('sender', 'fullName');

    if (!request) {
      return res.status(404).json({
        success: false,
        message: 'Connection request not found.',
      });
    }

    // Verify recipient ownership
    if (request.recipient.toString() !== req.user._id.toString()) {
      return res.status(403).json({
        success: false,
        message: 'You are not authorized to accept this connection request.',
      });
    }

    if (request.status !== 'pending') {
      return res.status(400).json({
        success: false,
        message: `This request is already ${request.status}.`,
      });
    }

    // Update request status
    request.status = 'accepted';
    await request.save();

    // Create canonical connection
    const [u1, u2] = Connection.getCanonicalPair(request.sender._id, req.user._id);

    const connection = await Connection.findOneAndUpdate(
      { user1: u1, user2: u2 },
      {
        user1: u1,
        user2: u2,
        originatingRequest: request._id,
        connectedAt: new Date(),
      },
      { upsert: true, new: true }
    );

    // Notify sender
    try {
      const notif = await Notification.create({
        recipient: request.sender._id,
        sender: req.user._id,
        type: 'request_accepted',
        title: 'Connection Accepted! 🤝',
        message: `${req.user.fullName} accepted your connection request. You can now exchange skills!`,
        link: '/connect',
        metadata: { connectionId: connection._id },
      });
      emitToUser(request.sender._id, 'notification:new', notif);
    } catch (notifErr) {
      console.warn('[Connect API] Notification warning:', notifErr.message);
    }

    res.status(200).json({
      success: true,
      message: `You are now connected with ${request.sender?.fullName || 'student'}!`,
      connection,
    });
  } catch (error) {
    console.error('[Connect API] Accept Request Error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to accept connection request.',
    });
  }
};

// =====================================================================
// 6. REJECT CONNECTION REQUEST
// =====================================================================
export const rejectConnectionRequest = async (req, res) => {
  try {
    const { id } = req.params;

    const request = await ConnectionRequest.findById(id);

    if (!request) {
      return res.status(404).json({
        success: false,
        message: 'Connection request not found.',
      });
    }

    if (request.recipient.toString() !== req.user._id.toString()) {
      return res.status(403).json({
        success: false,
        message: 'You are not authorized to decline this request.',
      });
    }

    if (request.status !== 'pending') {
      return res.status(400).json({
        success: false,
        message: `This request has already been ${request.status}.`,
      });
    }

    request.status = 'rejected';
    await request.save();

    res.status(200).json({
      success: true,
      message: 'Connection request declined.',
    });
  } catch (error) {
    console.error('[Connect API] Reject Request Error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to decline connection request.',
    });
  }
};

// =====================================================================
// 7. CANCEL OUTGOING REQUEST
// =====================================================================
export const cancelConnectionRequest = async (req, res) => {
  try {
    const { id } = req.params;

    const request = await ConnectionRequest.findById(id);

    if (!request) {
      return res.status(404).json({
        success: false,
        message: 'Connection request not found.',
      });
    }

    if (request.sender.toString() !== req.user._id.toString()) {
      return res.status(403).json({
        success: false,
        message: 'You are not authorized to cancel this request.',
      });
    }

    if (request.status !== 'pending') {
      return res.status(400).json({
        success: false,
        message: `Cannot cancel request with status "${request.status}".`,
      });
    }

    request.status = 'cancelled';
    await request.save();

    res.status(200).json({
      success: true,
      message: 'Connection request cancelled.',
    });
  } catch (error) {
    console.error('[Connect API] Cancel Request Error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to cancel connection request.',
    });
  }
};

// =====================================================================
// 8. GET ALL CONNECTIONS (My Connections)
// =====================================================================
export const getMyConnections = async (req, res) => {
  try {
    const { search, role } = req.query;

    const rawConnections = await Connection.find({
      $or: [{ user1: req.user._id }, { user2: req.user._id }],
    })
      .populate(
        'user1',
        'fullName name email department currentSemester semester collegeName college bio avatar isOnline lastSeen skillsOffered skillsWanted availability'
      )
      .populate(
        'user2',
        'fullName name email department currentSemester semester collegeName college bio avatar isOnline lastSeen skillsOffered skillsWanted availability'
      )
      .sort({ connectedAt: -1 })
      .lean();

    // Query current user's skills for complementary calculation
    const currentUserSkills = await loadUserSkillDocs(req.user._id);
    const { offered: myOffered, wanted: myWanted } = extractOfferedAndWanted(
      req.user,
      currentUserSkills
    );

    let connections = await Promise.all(
      rawConnections.map(async (conn) => {
        const peer =
          conn.user1._id.toString() === req.user._id.toString() ? conn.user2 : conn.user1;

        if (!peer) return null;

        const peerSkills = await loadUserSkillDocs(peer._id);
        const peerOfferedSkills = peerSkills.filter((s) =>
          ['teaching', 'teach', 'offered'].includes((s.type || '').toLowerCase())
        );
        const { offered: theirOffered, wanted: theirWanted } = extractOfferedAndWanted(
          peer,
          peerSkills
        );

        const canTeach = theirOffered.length > 0;
        const canLearn = theirWanted.length > 0;
        const isDualRole = canTeach && canLearn;

        const comp = getComplementarySkills(myOffered, myWanted, theirOffered, theirWanted);
        const peerName = (peer.fullName || peer.name || 'Student').trim();

        return {
          connectionId: conn._id,
          connectedAt: conn.connectedAt,
          student: {
            ...peer,
            fullName: peerName,
            name: peerName,
            collegeName: peer.collegeName || peer.college || '',
            currentSemester: peer.currentSemester || peer.semester || '',
            isOnline: isUserOnline(peer._id) || Boolean(peer.isOnline),
            skillsOffered: theirOffered,
            skillsWanted: theirWanted,
            offeredSkillsObjects: peerOfferedSkills, // useful for initiating skill session directly
            canTeach,
            canLearn,
            isDualRole,
            hasComplementaryMatch: comp.isComplementary,
            matchedExchange: comp,
          },
        };
      })
    );

    connections = connections.filter(Boolean);

    // Filter by search query if provided
    if (search && search.trim()) {
      const q = search.toLowerCase().trim();
      connections = connections.filter(
        (c) =>
          c.student.fullName?.toLowerCase().includes(q) ||
          c.student.email?.toLowerCase().includes(q) ||
          c.student.department?.toLowerCase().includes(q) ||
          c.student.skillsOffered?.some((s) => s.toLowerCase().includes(q)) ||
          c.student.skillsWanted?.some((s) => s.toLowerCase().includes(q))
      );
    }

    // Filter by capability if requested
    if (role && role !== 'all') {
      if (role === 'teacher') {
        connections = connections.filter((c) => c.student.canTeach);
      } else if (role === 'learner') {
        connections = connections.filter((c) => c.student.canLearn);
      } else if (role === 'dual') {
        connections = connections.filter((c) => c.student.isDualRole);
      }
    }

    res.status(200).json({
      success: true,
      count: connections.length,
      connections,
    });
  } catch (error) {
    console.error('[Connect API] Get Connections Error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch connected students.',
    });
  }
};

// =====================================================================
// 9. REMOVE CONNECTION
// =====================================================================
export const removeConnection = async (req, res) => {
  try {
    const { id } = req.params;

    // Id can be Connection ID or peer User ID
    const connection = await Connection.findOne({
      $or: [
        { _id: id, $or: [{ user1: req.user._id }, { user2: req.user._id }] },
        { user1: req.user._id, user2: id },
        { user1: id, user2: req.user._id },
      ],
    });

    if (!connection) {
      return res.status(404).json({
        success: false,
        message: 'Connection record not found.',
      });
    }

    await Connection.findByIdAndDelete(connection._id);

    res.status(200).json({
      success: true,
      message: 'Student connection removed successfully.',
    });
  } catch (error) {
    console.error('[Connect API] Remove Connection Error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to remove connection.',
    });
  }
};

// =====================================================================
// 10. GROUPS: CREATE STUDY / CLASS GROUP
// =====================================================================
export const createGroup = async (req, res) => {
  try {
    const {
      name,
      description,
      groupType,
      department,
      semester,
      capacity,
      joinApprovalSetting,
      expirationDate,
    } = req.body;

    if (!name || name.trim().length < 2) {
      return res.status(400).json({
        success: false,
        message: 'Group name must be at least 2 characters long.',
      });
    }

    // Generate unique join code
    let joinCode = '';
    let isUnique = false;
    while (!isUnique) {
      joinCode = StudyGroup.generateJoinCode('SWAP');
      const existing = await StudyGroup.findOne({ joinCode });
      if (!existing) isUnique = true;
    }

    const group = await StudyGroup.create({
      name: name.trim(),
      description: description ? description.trim() : '',
      groupType: groupType || 'study_group',
      department: department ? department.trim() : req.user.department || '',
      semester: semester ? semester.trim() : req.user.currentSemester || '',
      capacity: capacity ? Number(capacity) : 50,
      joinApprovalSetting: joinApprovalSetting || 'open',
      expirationDate: expirationDate ? new Date(expirationDate) : null,
      createdBy: req.user._id,
      joinCode,
      members: [
        {
          user: req.user._id,
          role: 'admin',
          joinedAt: new Date(),
        },
      ],
    });

    // Optional: invite or add selected connected students at creation time
    const { invitedUserIds = [], addConnectedIds = [] } = req.body;
    const directAddIds = Array.isArray(addConnectedIds) ? addConnectedIds : [];
    const inviteIds = Array.isArray(invitedUserIds) ? invitedUserIds : [];

    for (const targetId of directAddIds) {
      if (!targetId || targetId.toString() === req.user._id.toString()) continue;
      if (group.members.length >= group.capacity) break;
      const connected = await Connection.areConnected(req.user._id, targetId);
      if (connected && !group.isMember(targetId)) {
        group.members.push({ user: targetId, role: 'member', joinedAt: new Date() });
        emitToUser(targetId, 'group:joined', {
          groupId: group._id,
          groupName: group.name,
          joinCode: group.joinCode,
          user: { _id: targetId },
          addedBy: { _id: req.user._id, fullName: req.user.fullName },
        });
      }
    }

    for (const targetId of inviteIds) {
      if (!targetId || targetId.toString() === req.user._id.toString() || group.isMember(targetId)) continue;
      const target = await User.findById(targetId).select('_id fullName isActive');
      if (!target || !target.isActive) continue;
      group.invitations.push({
        user: target._id,
        invitedBy: req.user._id,
        status: 'pending',
        invitedAt: new Date(),
      });
      try {
        const notif = await Notification.create({
          recipient: target._id,
          sender: req.user._id,
          type: 'group_invitation',
          title: `Group Invitation: ${group.name}`,
          message: `${req.user.fullName} invited you to join "${group.name}" (Code: ${group.joinCode}).`,
          link: '/connect',
          metadata: { groupId: group._id, joinCode: group.joinCode },
        });
        emitToUser(target._id, 'notification:new', notif);
      } catch {
        // Non-fatal
      }
      emitToUser(target._id, 'group:invitation', {
        groupId: group._id,
        groupName: group.name,
        joinCode: group.joinCode,
        invitedBy: { _id: req.user._id, fullName: req.user.fullName },
      });
    }

    if (directAddIds.length > 0 || inviteIds.length > 0) {
      await group.save();
    }

    emitToUser(req.user._id, 'group:created', {
      groupId: group._id,
      groupName: group.name,
      joinCode: group.joinCode,
    });

    res.status(201).json({
      success: true,
      message: `Group "${group.name}" created successfully with code ${group.joinCode}!`,
      group,
    });
  } catch (error) {
    console.error('[Connect API] Create Group Error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to create group.',
      error: error.message,
    });
  }
};

// =====================================================================
// 11. GROUPS: GET MY GROUPS
// =====================================================================
export const getMyGroups = async (req, res) => {
  try {
    const groups = await StudyGroup.find({
      'members.user': req.user._id,
      isActive: true,
    })
      .populate('createdBy', 'fullName email department')
      .populate('members.user', 'fullName email department currentSemester isOnline skillsOffered skillsWanted')
      .sort({ createdAt: -1 })
      .lean();

    const formatted = groups.map((g) => ({
      ...g,
      members: (g.members || []).map((m) =>
        m.user
          ? { ...m, user: { ...m.user, isOnline: isUserOnline(m.user._id) || Boolean(m.user.isOnline) } }
          : m
      ),
      isAdmin:
        g.createdBy?._id?.toString() === req.user._id.toString() ||
        g.members?.some((m) => m.user?._id?.toString() === req.user._id.toString() && m.role === 'admin'),
      isCreator: g.createdBy?._id?.toString() === req.user._id.toString(),
      memberCount: g.members?.length || 0,
      pendingRequestsCount: g.pendingJoinRequests?.length || 0,
    }));

    res.status(200).json({
      success: true,
      count: formatted.length,
      groups: formatted,
    });
  } catch (error) {
    console.error('[Connect API] Get Groups Error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch your groups.',
    });
  }
};

// =====================================================================
// 12. GROUPS: GET GROUP DETAILS BY ID
// =====================================================================
export const getGroupById = async (req, res) => {
  try {
    const { id } = req.params;

    const group = await StudyGroup.findById(id)
      .populate('createdBy', 'fullName email department')
      .populate(
        'members.user',
        'fullName email department currentSemester bio isOnline skillsOffered skillsWanted availability'
      )
      .populate('pendingJoinRequests.user', 'fullName email department currentSemester skillsOffered')
      .lean();

    if (!group) {
      return res.status(404).json({
        success: false,
        message: 'Group not found.',
      });
    }

    // Check membership authorization
    const isMember = group.members.some(
      (m) => m.user?._id?.toString() === req.user._id.toString()
    );

    if (!isMember) {
      return res.status(403).json({
        success: false,
        message: 'You must be a member of this group to view its member roster.',
      });
    }

    const isAdmin =
      group.createdBy?._id?.toString() === req.user._id.toString() ||
      group.members.some(
        (m) => m.user?._id?.toString() === req.user._id.toString() && m.role === 'admin'
      );

    // Fetch skills from Skill collection for each group member
    const membersWithSkills = await Promise.all(
      group.members.map(async (m) => {
        if (!m.user) return m;
        const skills = await Skill.find({ user: m.user._id }).lean();
        const offered = skills.filter((s) => s.type === 'teaching' || s.type === 'teach').map((s) => s.name);
        const wanted = skills.filter((s) => s.type === 'learning' || s.type === 'learn').map((s) => s.name);

        return {
          ...m,
          user: {
            ...m.user,
            isOnline: isUserOnline(m.user._id) || Boolean(m.user.isOnline),
            skillsOffered: Array.from(new Set([...(m.user.skillsOffered || []), ...offered])),
            skillsWanted: Array.from(new Set([...(m.user.skillsWanted || []), ...wanted])),
          },
        };
      })
    );

    res.status(200).json({
      success: true,
      group: {
        ...group,
        members: membersWithSkills,
        isAdmin,
      },
    });
  } catch (error) {
    console.error('[Connect API] Get Group By ID Error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to retrieve group details.',
    });
  }
};

// =====================================================================
// 13. GROUPS: JOIN GROUP BY CODE
// =====================================================================
export const joinGroupByCode = async (req, res) => {
  try {
    const { code } = req.body;

    if (!code || !code.trim()) {
      return res.status(400).json({
        success: false,
        message: 'Please provide a valid group join code.',
      });
    }

    const cleanCode = code.toUpperCase().trim();

    const group = await StudyGroup.findOne({ joinCode: cleanCode, isActive: true });

    if (!group) {
      return res.status(404).json({
        success: false,
        message: 'Invalid or inactive group join code. Please check and try again.',
      });
    }

    // Expiration date check
    if (group.expirationDate && new Date() > new Date(group.expirationDate)) {
      return res.status(400).json({
        success: false,
        message: 'This group join code has expired.',
      });
    }

    // Already a member check
    if (group.isMember(req.user._id)) {
      return res.status(400).json({
        success: false,
        message: 'You are already a member of this group.',
      });
    }

    // Already requested approval check
    const alreadyRequested = group.pendingJoinRequests.some(
      (p) => p.user.toString() === req.user._id.toString()
    );
    if (alreadyRequested) {
      return res.status(400).json({
        success: false,
        message: 'Your request to join this group is already pending administrator approval.',
      });
    }

    // Capacity check
    if (group.members.length >= group.capacity) {
      return res.status(400).json({
        success: false,
        message: `This group is full (maximum capacity: ${group.capacity} students).`,
      });
    }

    // Handle approval setting
    if (group.joinApprovalSetting === 'approval_required') {
      group.pendingJoinRequests.push({
        user: req.user._id,
        requestedAt: new Date(),
      });
      await group.save();

      return res.status(200).json({
        success: true,
        pendingApproval: true,
        message: `Join request submitted for "${group.name}". A group administrator will review your request.`,
      });
    }

    // Direct Join (Open setting)
    // IMPORTANT SECURITY REQUIREMENT: A user joining via code receives role: 'member', NEVER admin!
    group.members.push({
      user: req.user._id,
      role: 'member',
      joinedAt: new Date(),
    });
    // Mark any pending invite for this user as accepted
    if (Array.isArray(group.invitations)) {
      for (const inv of group.invitations) {
        if (inv.user.toString() === req.user._id.toString() && inv.status === 'pending') {
          inv.status = 'accepted';
        }
      }
    }
    await group.save();

    const joinedPayload = {
      groupId: group._id,
      groupName: group.name,
      joinCode: group.joinCode,
      user: { _id: req.user._id, fullName: req.user.fullName, email: req.user.email },
    };
    emitToGroup(group._id, 'group:joined', joinedPayload);
    emitToUser(group.createdBy, 'group:joined', joinedPayload);

    res.status(200).json({
      success: true,
      pendingApproval: false,
      message: `🎉 Welcome! You have joined "${group.name}".`,
      group,
    });
  } catch (error) {
    console.error('[Connect API] Join Group Error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to join group.',
      error: error.message,
    });
  }
};

// =====================================================================
// 14. GROUPS: REGENERATE JOIN CODE (Admin Only)
// =====================================================================
export const regenerateGroupCode = async (req, res) => {
  try {
    const { id } = req.params;

    const group = await StudyGroup.findById(id);

    if (!group) {
      return res.status(404).json({
        success: false,
        message: 'Group not found.',
      });
    }

    if (!group.isAdmin(req.user._id)) {
      return res.status(403).json({
        success: false,
        message: 'Only group administrators can regenerate the join code.',
      });
    }

    let newCode = '';
    let isUnique = false;
    while (!isUnique) {
      newCode = StudyGroup.generateJoinCode('SWAP');
      const existing = await StudyGroup.findOne({ joinCode: newCode });
      if (!existing) isUnique = true;
    }

    group.joinCode = newCode;
    await group.save();

    res.status(200).json({
      success: true,
      message: `New join code generated: ${newCode}`,
      joinCode: newCode,
    });
  } catch (error) {
    console.error('[Connect API] Regenerate Code Error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to regenerate join code.',
    });
  }
};

async function evictUserFromActiveGroupRoom(groupId, userId, reason = 'removed') {
  try {
    const activeRooms = await VideoRoom.find({
      roomType: 'study_group',
      studyGroup: groupId,
      status: 'active',
    });
    const uidStr = userId.toString();
    const now = new Date();
    for (const room of activeRooms) {
      const wasActive = room.activeParticipants.some((p) => p.user.toString() === uidStr);
      if (wasActive) {
        room.activeParticipants = room.activeParticipants.filter(
          (p) => p.user.toString() !== uidStr
        );
        for (let i = room.participantLogs.length - 1; i >= 0; i--) {
          if (room.participantLogs[i].user.toString() === uidStr && !room.participantLogs[i].leftAt) {
            room.participantLogs[i].leftAt = now;
            break;
          }
        }
        await room.save();

        const openRecord = await MeetingParticipant.findOne({
          roomId: room.roomId,
          userId,
          leftAt: null,
        }).sort({ joinedAt: -1 });
        if (openRecord) {
          openRecord.leftAt = now;
          openRecord.durationSeconds = Math.max(
            0,
            Math.round((now - new Date(openRecord.joinedAt)) / 1000)
          );
          await openRecord.save();
        }

        const leftPayload = {
          roomId: room.roomId,
          userId: uidStr,
          activeCount: room.activeParticipants.length,
          reason,
        };
        emitToRoom(room.roomId, 'video:participant-left', leftPayload);
        emitToRoom(room.roomId, 'meeting:participant-left', leftPayload);
      }
      emitToUser(userId, 'video:call-ended', {
        roomId: room.roomId,
        reason: 'membership_revoked',
      });
    }
  } catch {
    // Non-fatal
  }
}

// =====================================================================
// 15. GROUPS: REMOVE MEMBER (Admin Only)
// =====================================================================
export const removeGroupMember = async (req, res) => {
  try {
    const { id, memberId } = req.params;

    const group = await StudyGroup.findById(id);

    if (!group) {
      return res.status(404).json({
        success: false,
        message: 'Group not found.',
      });
    }

    if (!group.isAdmin(req.user._id)) {
      return res.status(403).json({
        success: false,
        message: 'Only group administrators can remove members.',
      });
    }

    // Cannot remove group creator
    if (group.createdBy.toString() === memberId) {
      return res.status(400).json({
        success: false,
        message: 'The original group creator cannot be removed.',
      });
    }

    group.members = group.members.filter((m) => m.user.toString() !== memberId);
    await group.save();

    await evictUserFromActiveGroupRoom(group._id, memberId, 'removed');

    const leftPayload = {
      groupId: group._id,
      groupName: group.name,
      userId: memberId,
      removedBy: req.user._id,
    };
    emitToGroup(group._id, 'group:left', leftPayload);
    emitToUser(memberId, 'group:left', leftPayload);

    res.status(200).json({
      success: true,
      message: 'Member removed from group.',
    });
  } catch (error) {
    console.error('[Connect API] Remove Member Error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to remove member.',
    });
  }
};

// =====================================================================
// 16. GROUPS: LEAVE GROUP
// =====================================================================
export const leaveGroup = async (req, res) => {
  try {
    const { id } = req.params;

    const group = await StudyGroup.findById(id);

    if (!group) {
      return res.status(404).json({
        success: false,
        message: 'Group not found.',
      });
    }

    if (!group.isMember(req.user._id)) {
      return res.status(400).json({
        success: false,
        message: 'You are not a member of this group.',
      });
    }

    // If creator is leaving and other members exist
    if (group.createdBy.toString() === req.user._id.toString() && group.members.length > 1) {
      // Transfer creator to the next member
      const nextMember = group.members.find((m) => m.user.toString() !== req.user._id.toString());
      if (nextMember) {
        group.createdBy = nextMember.user;
        nextMember.role = 'admin';
      }
    }

    group.members = group.members.filter((m) => m.user.toString() !== req.user._id.toString());

    // If no members remain, deactivate group
    if (group.members.length === 0) {
      group.isActive = false;
    }

    await group.save();

    await evictUserFromActiveGroupRoom(group._id, req.user._id, 'left_group');

    const leftPayload = {
      groupId: group._id,
      groupName: group.name,
      userId: req.user._id,
      fullName: req.user.fullName,
    };
    emitToGroup(group._id, 'group:left', leftPayload);
    emitToUser(req.user._id, 'group:left', leftPayload);

    res.status(200).json({
      success: true,
      message: `You have left "${group.name}".`,
    });
  } catch (error) {
    console.error('[Connect API] Leave Group Error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to leave group.',
    });
  }
};

// =====================================================================
// 17. GROUPS: HANDLE JOIN REQUEST (Approve / Reject)
// =====================================================================
export const handleJoinRequest = async (req, res) => {
  try {
    const { id, userId } = req.params;
    const { action } = req.body; // 'approve' or 'reject'

    const group = await StudyGroup.findById(id);

    if (!group) {
      return res.status(404).json({
        success: false,
        message: 'Group not found.',
      });
    }

    if (!group.isAdmin(req.user._id)) {
      return res.status(403).json({
        success: false,
        message: 'Only group administrators can review join requests.',
      });
    }

    const requestIndex = group.pendingJoinRequests.findIndex(
      (p) => p.user.toString() === userId
    );

    if (requestIndex === -1) {
      return res.status(404).json({
        success: false,
        message: 'Pending join request for this user was not found.',
      });
    }

    if (action === 'approve') {
      if (group.members.length >= group.capacity) {
        return res.status(400).json({
          success: false,
          message: 'Group has reached maximum capacity.',
        });
      }

      group.pendingJoinRequests.splice(requestIndex, 1);
      group.members.push({
        user: userId,
        role: 'member',
        joinedAt: new Date(),
      });
      await group.save();

      const joinedPayload = {
        groupId: group._id,
        groupName: group.name,
        joinCode: group.joinCode,
        user: { _id: userId },
      };
      emitToGroup(group._id, 'group:joined', joinedPayload);
      emitToUser(userId, 'group:joined', joinedPayload);

      return res.status(200).json({
        success: true,
        message: 'Student join request approved.',
      });
    } else {
      // Reject
      group.pendingJoinRequests.splice(requestIndex, 1);
      await group.save();

      return res.status(200).json({
        success: true,
        message: 'Student join request declined.',
      });
    }
  } catch (error) {
    console.error('[Connect API] Handle Join Request Error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to process join request.',
    });
  }
};

// =====================================================================
// 18. GROUPS: INVITE OR ADD CONNECTED STUDENT TO GROUP (Admin Only)
// =====================================================================
export const inviteToGroup = async (req, res) => {
  try {
    const { id } = req.params;
    const { userId, email, addDirectly = false } = req.body;

    if (!userId && !email) {
      return res.status(400).json({
        success: false,
        message: 'Please provide a registered student email or user ID.',
      });
    }

    const group = await StudyGroup.findById(id);
    if (!group || !group.isActive) {
      return res.status(404).json({
        success: false,
        message: 'Group not found or inactive.',
      });
    }

    if (!group.isAdmin(req.user._id)) {
      return res.status(403).json({
        success: false,
        message: 'Only group administrators can invite or add students.',
      });
    }

    let targetUser = null;
    if (userId) {
      targetUser = await User.findById(userId).select('fullName email department isActive');
    } else {
      targetUser = await User.findOne({ email: email.toLowerCase().trim() }).select(
        'fullName email department isActive'
      );
    }

    if (!targetUser || !targetUser.isActive) {
      return res.status(404).json({
        success: false,
        message: 'No active registered student found with that email or ID.',
      });
    }

    if (group.isMember(targetUser._id)) {
      return res.status(400).json({
        success: false,
        message: `${targetUser.fullName} is already a member of this group.`,
      });
    }

    if (group.members.length >= group.capacity) {
      return res.status(400).json({
        success: false,
        message: `Group has reached maximum capacity (${group.capacity}).`,
      });
    }

    // Connected students can be added directly by the admin if requested
    if (addDirectly) {
      const isConnected = await Connection.areConnected(req.user._id, targetUser._id);
      if (!isConnected) {
        return res.status(403).json({
          success: false,
          message: 'Direct add is only available for connected students. Send a group invitation instead.',
        });
      }

      group.members.push({
        user: targetUser._id,
        role: 'member',
        joinedAt: new Date(),
      });
      group.pendingJoinRequests = group.pendingJoinRequests.filter(
        (p) => p.user.toString() !== targetUser._id.toString()
      );
      if (Array.isArray(group.invitations)) {
        group.invitations = group.invitations.filter(
          (inv) => inv.user.toString() !== targetUser._id.toString()
        );
      }
      await group.save();

      try {
        const notif = await Notification.create({
          recipient: targetUser._id,
          sender: req.user._id,
          type: 'group_invitation',
          title: `Added to Group: ${group.name}`,
          message: `${req.user.fullName} added you to "${group.name}" (Code: ${group.joinCode}).`,
          link: '/connect',
          metadata: { groupId: group._id, joinCode: group.joinCode },
        });
        emitToUser(targetUser._id, 'notification:new', notif);
      } catch {
        // Non-fatal
      }

      const joinedPayload = {
        groupId: group._id,
        groupName: group.name,
        joinCode: group.joinCode,
        user: { _id: targetUser._id, fullName: targetUser.fullName, email: targetUser.email },
        addedBy: { _id: req.user._id, fullName: req.user.fullName },
      };
      emitToGroup(group._id, 'group:joined', joinedPayload);
      emitToUser(targetUser._id, 'group:joined', joinedPayload);

      return res.status(200).json({
        success: true,
        addedDirectly: true,
        message: `${targetUser.fullName} added to "${group.name}".`,
      });
    }

    // Otherwise create or refresh pending invitation
    const existingInvite = (group.invitations || []).find(
      (inv) => inv.user.toString() === targetUser._id.toString() && inv.status === 'pending'
    );
    if (existingInvite) {
      return res.status(400).json({
        success: false,
        message: `An invitation to "${group.name}" has already been sent to ${targetUser.fullName}.`,
      });
    }

    group.invitations.push({
      user: targetUser._id,
      invitedBy: req.user._id,
      status: 'pending',
      invitedAt: new Date(),
    });
    await group.save();

    try {
      const notif = await Notification.create({
        recipient: targetUser._id,
        sender: req.user._id,
        type: 'group_invitation',
        title: `Group Invitation: ${group.name}`,
        message: `${req.user.fullName} invited you to join "${group.name}" (Code: ${group.joinCode}).`,
        link: '/connect',
        metadata: { groupId: group._id, joinCode: group.joinCode },
      });
      emitToUser(targetUser._id, 'notification:new', notif);
    } catch {
      // Non-fatal
    }

    emitToUser(targetUser._id, 'group:invitation', {
      groupId: group._id,
      groupName: group.name,
      description: group.description,
      groupType: group.groupType,
      joinCode: group.joinCode,
      invitedBy: {
        _id: req.user._id,
        fullName: req.user.fullName,
        email: req.user.email,
      },
    });

    return res.status(200).json({
      success: true,
      addedDirectly: false,
      message: `Group invitation sent to ${targetUser.fullName}.`,
    });
  } catch (error) {
    console.error('[Connect API] Invite To Group Error:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to invite student to group.',
      error: error.message,
    });
  }
};

// =====================================================================
// 19. GROUPS: GET MY PENDING GROUP INVITATIONS
// =====================================================================
export const getMyGroupInvitations = async (req, res) => {
  try {
    const groups = await StudyGroup.find({
      isActive: true,
      invitations: {
        $elemMatch: { user: req.user._id, status: 'pending' },
      },
    })
      .populate('createdBy', 'fullName email department')
      .populate('invitations.invitedBy', 'fullName email')
      .lean();

    const invitations = groups.map((g) => {
      const myInv = (g.invitations || []).find(
        (inv) => inv.user.toString() === req.user._id.toString() && inv.status === 'pending'
      );
      return {
        groupId: g._id,
        groupName: g.name,
        description: g.description,
        groupType: g.groupType,
        joinCode: g.joinCode,
        memberCount: g.members?.length || 0,
        capacity: g.capacity,
        invitedBy: myInv?.invitedBy || g.createdBy,
        invitedAt: myInv?.invitedAt || g.createdAt,
      };
    });

    return res.status(200).json({
      success: true,
      count: invitations.length,
      invitations,
    });
  } catch (error) {
    console.error('[Connect API] Get Group Invitations Error:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to load group invitations.',
    });
  }
};

// =====================================================================
// 20. GROUPS: RESPOND TO GROUP INVITATION (Accept / Decline)
// =====================================================================
export const respondToGroupInvitation = async (req, res) => {
  try {
    const { id } = req.params;
    const { action } = req.body; // 'accept' | 'decline'

    if (!['accept', 'decline'].includes(action)) {
      return res.status(400).json({
        success: false,
        message: 'Action must be "accept" or "decline".',
      });
    }

    const group = await StudyGroup.findById(id);
    if (!group || !group.isActive) {
      return res.status(404).json({
        success: false,
        message: 'Group not found or inactive.',
      });
    }

    const inv = (group.invitations || []).find(
      (i) => i.user.toString() === req.user._id.toString() && i.status === 'pending'
    );

    if (!inv) {
      return res.status(404).json({
        success: false,
        message: 'Pending group invitation not found.',
      });
    }

    if (action === 'accept') {
      if (group.members.length >= group.capacity) {
        return res.status(400).json({
          success: false,
          message: 'This group has reached maximum capacity.',
        });
      }

      inv.status = 'accepted';
      if (!group.isMember(req.user._id)) {
        group.members.push({
          user: req.user._id,
          role: 'member',
          joinedAt: new Date(),
        });
      }
      await group.save();

      const joinedPayload = {
        groupId: group._id,
        groupName: group.name,
        joinCode: group.joinCode,
        user: { _id: req.user._id, fullName: req.user.fullName, email: req.user.email },
      };
      emitToGroup(group._id, 'group:joined', joinedPayload);
      emitToUser(group.createdBy, 'group:joined', joinedPayload);

      return res.status(200).json({
        success: true,
        message: `You have joined "${group.name}"!`,
        group,
      });
    }

    inv.status = 'declined';
    await group.save();

    return res.status(200).json({
      success: true,
      message: `Declined invitation to "${group.name}".`,
    });
  } catch (error) {
    console.error('[Connect API] Respond Group Invitation Error:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to respond to group invitation.',
    });
  }
};
