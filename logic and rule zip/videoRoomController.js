import VideoRoom from '../models/VideoRoom.js';
import CallSession from '../models/CallSession.js';
import Meeting from '../models/Meeting.js';
import MeetingParticipant from '../models/MeetingParticipant.js';
import User from '../models/User.js';
import StudyGroup from '../models/StudyGroup.js';
import Session from '../models/Session.js';
import Notification from '../models/Notification.js';
import { authorizeVideoRoomAccess } from '../utils/roomAuth.js';
import {
  emitToUser,
  emitToRoom,
  emitToGroup,
  getOnlineUserIds,
  clearRoomDisconnectTimer,
} from '../utils/socketService.js';

const JITSI_DOMAIN = process.env.JITSI_DOMAIN || 'meet.jit.si';
const DEFAULT_CALL_RING_TIMEOUT_MS = 45000;

// Active ringing timeout timers keyed by roomId
const callRingTimers = new Map();

function getCallRingTimeoutMs() {
  const parsed = Number(process.env.CALL_RING_TIMEOUT_MS);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_CALL_RING_TIMEOUT_MS;
}

export function clearCallRingTimer(roomId) {
  if (!roomId) return;
  const timer = callRingTimers.get(roomId);
  if (timer) {
    clearTimeout(timer);
    callRingTimers.delete(roomId);
  }
}

export function clearAllCallTimers() {
  for (const timer of callRingTimers.values()) {
    clearTimeout(timer);
  }
  callRingTimers.clear();
}

function computeDurationSeconds(start, end = new Date()) {
  if (!start) return 0;
  const diff = Math.round((new Date(end).getTime() - new Date(start).getTime()) / 1000);
  return Math.max(0, diff);
}

async function markCallAsMissed(roomId) {
  clearCallRingTimer(roomId);
  try {
    const now = new Date();
    const room = await VideoRoom.findOneAndUpdate(
      { roomId, status: 'ringing' },
      { $set: { status: 'missed', endedAt: now } },
      { new: true }
    )
      .populate('host', 'fullName email department')
      .populate('invitedUser', 'fullName email department');

    if (!room) return null;

    await Promise.all([
      CallSession.findOneAndUpdate(
        { roomId, status: 'ringing' },
        { $set: { status: 'missed', endedAt: now, duration: 0 } }
      ),
      Meeting.findOneAndUpdate(
        { roomId, status: 'ringing' },
        { $set: { status: 'missed', endTime: now, duration: 0 } }
      ),
    ]);

    try {
      if (room.invitedUser?._id) {
        const notif = await Notification.create({
          recipient: room.invitedUser._id,
          sender: room.host?._id || null,
          type: 'video_call_missed',
          title: 'Missed Video Call',
          message: `You missed a video call from ${room.host?.fullName || 'a classmate'}.`,
          link: '/connect',
          metadata: { roomId: room.roomId },
        });
        emitToUser(room.invitedUser._id, 'notification:new', notif);
      }
    } catch {
      // Non-fatal
    }

    const missedPayload = {
      roomId: room.roomId,
      callerId: room.host?._id?.toString(),
      callerName: room.host?.fullName,
      receiverId: room.invitedUser?._id?.toString(),
      receiverName: room.invitedUser?.fullName,
      endedAt: now.toISOString(),
      reason: 'missed',
    };

    if (room.host?._id) {
      emitToUser(room.host._id, 'call:missed', missedPayload);
      emitToUser(room.host._id, 'video:call-ended', missedPayload);
    }
    if (room.invitedUser?._id) {
      emitToUser(room.invitedUser._id, 'call:missed', missedPayload);
      emitToUser(room.invitedUser._id, 'video:call-ended', missedPayload);
    }
    emitToRoom(room.roomId, 'call:missed', missedPayload);
    emitToRoom(room.roomId, 'video:call-ended', missedPayload);

    return room;
  } catch {
    return null;
  }
}

function scheduleMissedCallTimeout(roomId, timeoutMs) {
  clearCallRingTimer(roomId);
  const timer = setTimeout(() => {
    callRingTimers.delete(roomId);
    markCallAsMissed(roomId);
  }, timeoutMs);
  if (typeof timer.unref === 'function') {
    timer.unref();
  }
  callRingTimers.set(roomId, timer);
}

function getConfiguredIceServers() {
  const servers = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
  ];

  const turnUrls = (process.env.TURN_URLS || '')
    .split(',')
    .map((u) => u.trim())
    .filter(Boolean);

  if (turnUrls.length > 0) {
    const turnConfig = { urls: turnUrls };
    if (process.env.TURN_USERNAME) {
      turnConfig.username = process.env.TURN_USERNAME;
    }
    if (process.env.TURN_CREDENTIAL) {
      turnConfig.credential = process.env.TURN_CREDENTIAL;
    }
    servers.push(turnConfig);
  }

  return servers;
}

function formatRoomResponse(room, reqUser, auth, includeJitsi = false) {
  const obj = room.toObject ? room.toObject() : { ...room };
  // Never expose raw jitsiRoomName unless explicitly authorized & active
  const jitsiRoomName = obj.jitsiRoomName;
  delete obj.jitsiRoomName;

  const response = {
    ...obj,
    isHost: auth?.isHost ?? false,
    isAdmin: auth?.isAdmin ?? false,
  };

  if (includeJitsi && obj.status === 'active') {
    response.jitsiConfig = {
      domain: JITSI_DOMAIN,
      roomName: jitsiRoomName,
      displayName: reqUser.fullName || reqUser.name || 'SkillSwap Student',
      email: reqUser.email,
    };
    response.iceServers = getConfiguredIceServers();
  }

  return response;
}

/**
 * @route   GET /api/video-rooms/online-users
 * @desc    Return currently online user IDs tracked by Socket.IO
 * @access  Private
 */
export const getOnlineUsers = async (req, res) => {
  return res.status(200).json({
    success: true,
    onlineUserIds: getOnlineUserIds(),
  });
};

/**
 * @route   POST /api/video-rooms/direct
 * @desc    Initiate a private 1-on-1 video call request by registered email or userId
 * @access  Private
 */
export const initiateDirectCall = async (req, res) => {
  try {
    const { recipientEmail, recipientId, title } = req.body;

    if (!recipientEmail && !recipientId) {
      return res.status(400).json({
        success: false,
        message: 'Please provide the registered student email ID or user ID.',
      });
    }

    let targetUser = null;
    if (recipientId) {
      targetUser = await User.findById(recipientId).select(
        'fullName name email department avatar isActive isOnline'
      );
    } else if (recipientEmail) {
      targetUser = await User.findOne({
        email: recipientEmail.toLowerCase().trim(),
      }).select('fullName name email department avatar isActive isOnline');
    }

    if (!targetUser || targetUser.isActive === false) {
      return res.status(404).json({
        success: false,
        message: 'No active registered student found with that email ID.',
      });
    }

    const targetDisplayName = targetUser.fullName || targetUser.name || targetUser.email;

    if (targetUser._id.toString() === req.user._id.toString()) {
      return res.status(400).json({
        success: false,
        message: 'You cannot start a peer video call with yourself.',
      });
    }

    // Cancel any stale ringing calls initiated by this caller to the same recipient
    const staleRooms = await VideoRoom.find({
      roomType: 'direct_email',
      host: req.user._id,
      invitedUser: targetUser._id,
      status: 'ringing',
    }).select('roomId');

    if (staleRooms.length > 0) {
      const staleIds = staleRooms.map((r) => r.roomId);
      for (const sid of staleIds) clearCallRingTimer(sid);
      const now = new Date();
      await Promise.all([
        VideoRoom.updateMany(
          { roomId: { $in: staleIds } },
          { status: 'ended', endedAt: now, endedBy: req.user._id }
        ),
        CallSession.updateMany(
          { roomId: { $in: staleIds }, status: 'ringing' },
          { status: 'ended', endedAt: now }
        ),
        Meeting.updateMany(
          { roomId: { $in: staleIds }, status: 'ringing' },
          { status: 'ended', endTime: now }
        ),
      ]);
    }

    const { roomId, jitsiRoomName } = VideoRoom.generateIdentifiers();
    const { meetingId, meetingCode } = Meeting.generateMeetingIdentifiers();
    const timeoutMs = getCallRingTimeoutMs();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + timeoutMs);
    const roomTitle = (title || `1-on-1 Video Call with ${targetDisplayName}`).trim().slice(0, 140);

    const room = await VideoRoom.create({
      roomId,
      jitsiRoomName,
      meetingId,
      meetingCode,
      title: roomTitle,
      roomType: 'direct_email',
      host: req.user._id,
      invitedUser: targetUser._id,
      allowedParticipants: [req.user._id, targetUser._id],
      status: 'ringing',
      expiresAt,
    });

    const [callSession] = await Promise.all([
      CallSession.create({
        callerId: req.user._id,
        receiverId: targetUser._id,
        roomId: room.roomId,
        callType: 'direct_video',
        status: 'ringing',
        startedAt: now,
        expiresAt,
      }),
      Meeting.create({
        meetingId,
        roomId: room.roomId,
        meetingCode,
        meetingName: roomTitle,
        createdBy: req.user._id,
        participants: [req.user._id, targetUser._id],
        meetingType: 'one_to_one',
        status: 'ringing',
        startTime: now,
      }),
    ]);

    scheduleMissedCallTimeout(room.roomId, timeoutMs);

    await room.populate('host', 'fullName email department avatar isOnline');
    await room.populate('invitedUser', 'fullName email department avatar isOnline');

    // Persist notification
    try {
      const notif = await Notification.create({
        recipient: targetUser._id,
        sender: req.user._id,
        type: 'video_call_invite',
        title: `Incoming Video Call from ${req.user.fullName}`,
        message: `${req.user.fullName} (${req.user.email}) is calling you on SkillSwap Live Video.`,
        link: `/room/${room.roomId}`,
        metadata: { roomId: room.roomId, meetingId, callSessionId: callSession._id, roomType: 'direct_email' },
      });
      emitToUser(targetUser._id, 'notification:new', notif);
    } catch (notifErr) {
      console.warn('[VideoRoom Notification Warning]', notifErr.message);
    }

    const incomingPayload = {
      roomId: room.roomId,
      meetingId,
      meetingCode,
      callSessionId: callSession._id,
      title: room.title,
      roomType: room.roomType,
      expiresAt: expiresAt.toISOString(),
      caller: {
        _id: req.user._id,
        fullName: req.user.fullName,
        email: req.user.email,
        department: req.user.department,
        avatar: req.user.avatar,
      },
      createdAt: room.createdAt,
    };

    // Real-time Socket.IO incoming call event to recipient (legacy + canonical)
    emitToUser(targetUser._id, 'video:incoming-call', incomingPayload);
    emitToUser(targetUser._id, 'call:incoming', incomingPayload);

    return res.status(201).json({
      success: true,
      message: `Calling ${targetDisplayName}... Waiting for them to accept.`,
      room: formatRoomResponse(room, req.user, { isHost: true, isAdmin: true }, false),
    });
  } catch (error) {
    console.error('[Initiate Direct Call Error]', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to initiate video call.',
      error: error.message,
    });
  }
};

/**
 * @route   PATCH /api/video-rooms/:roomId/accept
 * @desc    Recipient accepts an incoming 1-on-1 video call
 * @access  Private (Invited recipient only)
 */
export const acceptDirectCall = async (req, res) => {
  try {
    const room = await VideoRoom.findOne({ roomId: req.params.roomId })
      .populate('host', 'fullName email department avatar')
      .populate('invitedUser', 'fullName email department avatar');

    if (!room) {
      return res.status(404).json({ success: false, message: 'Video room not found.' });
    }

    if (room.roomType !== 'direct_email') {
      return res.status(400).json({
        success: false,
        message: 'Only direct 1-on-1 call invites require explicit acceptance.',
      });
    }

    if (room.invitedUser?._id.toString() !== req.user._id.toString()) {
      return res.status(403).json({
        success: false,
        message: 'Only the invited student can accept this video call.',
      });
    }

    if (['ended', 'declined', 'missed'].includes(room.status)) {
      return res.status(400).json({
        success: false,
        message: `Cannot accept a call that has already ${room.status}.`,
      });
    }

    if (room.status === 'ringing' && room.expiresAt && new Date() > new Date(room.expiresAt)) {
      await markCallAsMissed(room.roomId);
      return res.status(410).json({
        success: false,
        message: 'This video call invitation has expired.',
      });
    }

    clearCallRingTimer(room.roomId);

    if (room.status === 'ringing') {
      const now = new Date();
      room.status = 'active';
      room.startedAt = now;
      room.answeredAt = now;
      await room.save();

      await Promise.all([
        CallSession.findOneAndUpdate(
          { roomId: room.roomId, status: 'ringing' },
          { $set: { status: 'accepted', answeredAt: now } }
        ),
        Meeting.findOneAndUpdate(
          { roomId: room.roomId },
          { $set: { status: 'active', startTime: now } }
        ),
      ]);

      try {
        await Notification.create({
          recipient: room.host._id,
          sender: req.user._id,
          type: 'video_call_accepted',
          title: 'Video Call Accepted',
          message: `${req.user.fullName} accepted your video call.`,
          link: `/room/${room.roomId}`,
          metadata: { roomId: room.roomId },
        });
      } catch (notifErr) {
        console.warn('[VideoRoom Accept Notification Warning]', notifErr.message);
      }

      const acceptedPayload = {
        roomId: room.roomId,
        meetingId: room.meetingId,
        acceptedBy: {
          _id: req.user._id,
          fullName: req.user.fullName,
        },
        answeredAt: now.toISOString(),
      };

      emitToUser(room.host._id, 'video:call-accepted', acceptedPayload);
      emitToUser(room.host._id, 'call:accepted', acceptedPayload);
      emitToUser(room.host._id, 'meeting:started', acceptedPayload);
      emitToRoom(room.roomId, 'video:call-accepted', acceptedPayload);
      emitToRoom(room.roomId, 'call:accepted', acceptedPayload);
      emitToRoom(room.roomId, 'meeting:started', acceptedPayload);
    }

    return res.status(200).json({
      success: true,
      message: 'Call accepted. Joining video room...',
      room: formatRoomResponse(room, req.user, { isHost: false, isAdmin: false }, true),
    });
  } catch (error) {
    console.error('[Accept Direct Call Error]', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to accept video call.',
      error: error.message,
    });
  }
};

/**
 * @route   PATCH /api/video-rooms/:roomId/decline
 * @desc    Recipient declines an incoming 1-on-1 video call
 * @access  Private (Invited recipient only)
 */
export const declineDirectCall = async (req, res) => {
  try {
    const room = await VideoRoom.findOne({ roomId: req.params.roomId });

    if (!room) {
      return res.status(404).json({ success: false, message: 'Video room not found.' });
    }

    if (room.roomType !== 'direct_email') {
      return res.status(400).json({ success: false, message: 'Only direct call invites can be declined.' });
    }

    if (room.invitedUser?.toString() !== req.user._id.toString()) {
      return res.status(403).json({
        success: false,
        message: 'Only the invited student can decline this video call.',
      });
    }

    if (room.status !== 'ringing') {
      return res.status(400).json({
        success: false,
        message: `Call is already ${room.status}.`,
      });
    }

    clearCallRingTimer(room.roomId);

    const now = new Date();
    room.status = 'declined';
    room.endedAt = now;
    room.endedBy = req.user._id;
    await room.save();

    await Promise.all([
      CallSession.findOneAndUpdate(
        { roomId: room.roomId, status: 'ringing' },
        { $set: { status: 'rejected', endedAt: now, duration: 0 } }
      ),
      Meeting.findOneAndUpdate(
        { roomId: room.roomId },
        { $set: { status: 'rejected', endTime: now, duration: 0 } }
      ),
    ]);

    try {
      const notif = await Notification.create({
        recipient: room.host,
        sender: req.user._id,
        type: 'video_call_declined',
        title: 'Video Call Declined',
        message: `${req.user.fullName} declined your video call.`,
        link: '/connect',
        metadata: { roomId: room.roomId },
      });
      emitToUser(room.host, 'notification:new', notif);
    } catch (notifErr) {
      console.warn('[VideoRoom Decline Notification Warning]', notifErr.message);
    }

    const rejectedPayload = {
      roomId: room.roomId,
      declinedBy: {
        _id: req.user._id,
        fullName: req.user.fullName,
      },
      rejectedBy: {
        _id: req.user._id,
        fullName: req.user.fullName,
      },
    };

    emitToUser(room.host, 'video:call-declined', rejectedPayload);
    emitToUser(room.host, 'call:rejected', rejectedPayload);
    emitToRoom(room.roomId, 'video:call-declined', rejectedPayload);
    emitToRoom(room.roomId, 'call:rejected', rejectedPayload);

    return res.status(200).json({
      success: true,
      message: 'Video call declined.',
    });
  } catch (error) {
    console.error('[Decline Direct Call Error]', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to decline video call.',
      error: error.message,
    });
  }
};

/**
 * @route   PATCH /api/video-rooms/:roomId/miss
 * @desc    Mark an unanswered ringing call as missed (callable by host or receiver on timeout)
 * @access  Private
 */
export const missDirectCall = async (req, res) => {
  try {
    const room = await VideoRoom.findOne({ roomId: req.params.roomId });
    if (!room) {
      return res.status(404).json({ success: false, message: 'Video room not found.' });
    }

    const auth = await authorizeVideoRoomAccess(room, req.user._id);
    if (!auth.allowed) {
      return res.status(403).json({ success: false, message: auth.reason });
    }

    if (room.status !== 'ringing') {
      return res.status(200).json({
        success: true,
        status: room.status,
        message: `Call is already ${room.status}.`,
      });
    }

    const updated = await markCallAsMissed(room.roomId);
    return res.status(200).json({
      success: true,
      status: updated?.status || 'missed',
      message: 'Call marked as missed.',
    });
  } catch (error) {
    console.error('[Miss Direct Call Error]', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to update missed call status.',
    });
  }
};

async function findOrCreateGroupRoom(group, user) {
  let room = await VideoRoom.findOne({
    roomType: 'study_group',
    studyGroup: group._id,
    status: 'active',
  })
    .populate('host', 'fullName email department avatar')
    .populate('studyGroup', 'name groupType joinCode department');

  let isNewRoom = false;

  if (!room) {
    const { roomId, jitsiRoomName } = VideoRoom.generateIdentifiers();
    const { meetingId, meetingCode } = Meeting.generateMeetingIdentifiers(group.joinCode);
    const now = new Date();
    const roomTitle = `${group.name} (${group.joinCode})`;

    try {
      room = await VideoRoom.create({
        roomId,
        jitsiRoomName,
        meetingId,
        meetingCode,
        title: roomTitle,
        roomType: 'study_group',
        host: user._id,
        studyGroup: group._id,
        status: 'active',
        startedAt: now,
      });

      await Meeting.create({
        meetingId,
        roomId: room.roomId,
        meetingCode,
        meetingName: group.name,
        createdBy: user._id,
        studyGroup: group._id,
        participants: [user._id],
        meetingType: 'group',
        status: 'active',
        startTime: now,
      });

      await room.populate('host', 'fullName email department avatar');
      await room.populate('studyGroup', 'name groupType joinCode department');
      isNewRoom = true;

      const startedPayload = {
        roomId: room.roomId,
        meetingId,
        meetingCode,
        groupId: group._id,
        groupName: group.name,
        joinCode: group.joinCode,
        startedBy: {
          _id: user._id,
          fullName: user.fullName,
        },
      };

      emitToGroup(group._id, 'meeting:started', startedPayload);

      // Notify other group members in real time
      for (const member of group.members) {
        const mId = member.user.toString();
        if (mId !== user._id.toString()) {
          emitToUser(mId, 'video:group-call-started', startedPayload);
          emitToUser(mId, 'meeting:started', startedPayload);
        }
      }
    } catch (err) {
      // Handle concurrent start race via unique partial index
      if (err.code === 11000) {
        room = await VideoRoom.findOne({
          roomType: 'study_group',
          studyGroup: group._id,
          status: 'active',
        })
          .populate('host', 'fullName email department avatar')
          .populate('studyGroup', 'name groupType joinCode department');
        isNewRoom = false;
      } else {
        throw err;
      }
    }
  }

  return { room, isNewRoom };
}

/**
 * @route   POST /api/video-rooms/group/:groupId
 * @desc    Start or join a group video class for a StudyGroup (members only)
 * @access  Private (Group members only)
 */
export const startOrJoinGroupRoom = async (req, res) => {
  try {
    const group = await StudyGroup.findById(req.params.groupId);

    if (!group || !group.isActive) {
      return res.status(404).json({
        success: false,
        message: 'Study group not found or inactive.',
      });
    }

    if (group.expirationDate && new Date() > new Date(group.expirationDate)) {
      return res.status(400).json({
        success: false,
        message: 'This group join code has expired.',
      });
    }

    if (!group.isMember(req.user._id)) {
      return res.status(403).json({
        success: false,
        message: 'Access denied. Only members of this Class/Team group can enter its video room.',
      });
    }

    const { room, isNewRoom } = await findOrCreateGroupRoom(group, req.user);
    const auth = {
      isHost: room.host._id.toString() === req.user._id.toString(),
      isAdmin: group.isAdmin(req.user._id),
    };

    return res.status(isNewRoom ? 201 : 200).json({
      success: true,
      message: isNewRoom
        ? `Started live video room for "${group.name}".`
        : `Joining active live video room for "${group.name}".`,
      room: formatRoomResponse(room, req.user, auth, true),
    });
  } catch (error) {
    console.error('[Start/Join Group Room Error]', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to launch group video room.',
      error: error.message,
    });
  }
};

/**
 * @route   POST /api/video-rooms/join-by-code
 * @desc    Validate Class/Team Code or Meeting Code and join its live video room
 * @access  Private (Authorized members/participants only)
 */
export const joinVideoRoomByCode = async (req, res) => {
  try {
    const { code } = req.body;

    if (!code || !code.trim()) {
      return res.status(400).json({
        success: false,
        message: 'Please provide a valid Class/Team or Meeting code.',
      });
    }

    const rawCode = code.trim();
    const cleanCode = rawCode.toUpperCase();

    // 1. Check StudyGroup joinCode first
    const group = await StudyGroup.findOne({ joinCode: cleanCode, isActive: true });

    if (group) {
      if (group.expirationDate && new Date() > new Date(group.expirationDate)) {
        return res.status(400).json({
          success: false,
          message: 'This Class/Team code has expired.',
        });
      }

      if (!group.isMember(req.user._id)) {
        return res.status(403).json({
          success: false,
          requiresGroupJoin: true,
          joinApprovalSetting: group.joinApprovalSetting,
          groupName: group.name,
          message:
            group.joinApprovalSetting === 'approval_required'
              ? `This group ("${group.name}") requires admin approval before you can enter its video room.`
              : `You must join "${group.name}" with this code first before entering its video room.`,
        });
      }

      const { room, isNewRoom } = await findOrCreateGroupRoom(group, req.user);
      const auth = {
        isHost: room.host._id.toString() === req.user._id.toString(),
        isAdmin: group.isAdmin(req.user._id),
      };

      return res.status(isNewRoom ? 201 : 200).json({
        success: true,
        message: `Verified membership in "${group.name}". Entering video room...`,
        room: formatRoomResponse(room, req.user, auth, true),
      });
    }

    // 2. Otherwise check VideoRoom by meetingCode, roomId, or meetingId
    const directRoom = await VideoRoom.findOne({
      $or: [
        { meetingCode: cleanCode },
        { roomId: rawCode },
        { meetingId: rawCode },
      ],
    })
      .populate('host', 'fullName email department avatar')
      .populate('invitedUser', 'fullName email department avatar')
      .populate('studyGroup', 'name groupType joinCode department');

    if (!directRoom) {
      return res.status(404).json({
        success: false,
        message: 'Invalid or inactive Class/Team or Meeting code.',
      });
    }

    const auth = await authorizeVideoRoomAccess(directRoom, req.user._id);
    if (!auth.allowed) {
      return res.status(403).json({
        success: false,
        message: auth.reason,
      });
    }

    if (['ended', 'declined', 'missed'].includes(directRoom.status)) {
      return res.status(400).json({
        success: false,
        message: `This video meeting has already ${directRoom.status}.`,
      });
    }

    return res.status(200).json({
      success: true,
      message: 'Meeting code verified. Entering video room...',
      room: formatRoomResponse(directRoom, req.user, auth, directRoom.status === 'active'),
    });
  } catch (error) {
    console.error('[Join Video Room By Code Error]', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to join video room with code.',
      error: error.message,
    });
  }
};

/**
 * @route   POST /api/video-rooms/session/:sessionId
 * @desc    Create or retrieve an authorized VideoRoom for a scheduled Exchange Session
 * @access  Private (Session Teacher or Learner only)
 */
export const getOrCreateSessionRoom = async (req, res) => {
  try {
    const session = await Session.findById(req.params.sessionId)
      .populate('teacher', 'fullName email department')
      .populate('learner', 'fullName email department');

    if (!session) {
      return res.status(404).json({ success: false, message: 'Session not found.' });
    }

    const userIdStr = req.user._id.toString();
    const isTeacher = session.teacher._id.toString() === userIdStr;
    const isLearner = session.learner._id.toString() === userIdStr;

    if (!isTeacher && !isLearner) {
      return res.status(403).json({
        success: false,
        message: 'Unauthorized. You are not a participant in this exchange session.',
      });
    }

    if (session.status === 'Cancelled' || session.status === 'Completed') {
      return res.status(400).json({
        success: false,
        message: `Cannot join a video room for a ${session.status.toLowerCase()} session.`,
      });
    }

    let room = null;
    if (session.videoRoom) {
      room = await VideoRoom.findById(session.videoRoom)
        .populate('host', 'fullName email department avatar')
        .populate('invitedUser', 'fullName email department avatar');
    }

    if (!room || ['ended', 'declined', 'missed'].includes(room.status)) {
      const { roomId, jitsiRoomName } = VideoRoom.generateIdentifiers();
      const { meetingId, meetingCode } = Meeting.generateMeetingIdentifiers();
      const now = new Date();
      const title = `${session.skillName} — Peer Session`;

      room = await VideoRoom.create({
        roomId,
        jitsiRoomName,
        meetingId,
        meetingCode,
        title,
        roomType: 'exchange_session',
        host: session.teacher._id,
        invitedUser: session.learner._id,
        exchangeSession: session._id,
        allowedParticipants: [session.teacher._id, session.learner._id],
        status: 'active',
        startedAt: now,
      });

      await Meeting.create({
        meetingId,
        roomId: room.roomId,
        meetingCode,
        meetingName: title,
        createdBy: session.teacher._id,
        participants: [session.teacher._id, session.learner._id],
        meetingType: 'exchange_session',
        status: 'active',
        startTime: now,
      });

      await room.populate('host', 'fullName email department avatar');
      await room.populate('invitedUser', 'fullName email department avatar');

      session.videoRoom = room._id;
      session.roomId = room.roomId;
      session.meetingLink = `/room/${room.roomId}`;
      await session.save();
    }

    const auth = await authorizeVideoRoomAccess(room, req.user._id);
    return res.status(200).json({
      success: true,
      room: formatRoomResponse(room, req.user, auth, true),
    });
  } catch (error) {
    console.error('[Session VideoRoom Error]', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to prepare exchange session video room.',
      error: error.message,
    });
  }
};

/**
 * @route   GET /api/video-rooms/history
 * @desc    List active and past video rooms the authenticated user is authorized for
 * @access  Private
 */
export const getMyVideoRooms = async (req, res) => {
  try {
    const myGroups = await StudyGroup.find({
      'members.user': req.user._id,
      isActive: true,
    })
      .select('_id')
      .lean();

    const myGroupIds = myGroups.map((g) => g._id);

    const rooms = await VideoRoom.find({
      $or: [
        { host: req.user._id },
        { invitedUser: req.user._id },
        { allowedParticipants: req.user._id },
        { studyGroup: { $in: myGroupIds } },
      ],
    })
      .select('-jitsiRoomName')
      .populate('host', 'fullName email department')
      .populate('invitedUser', 'fullName email department')
      .populate('studyGroup', 'name joinCode groupType')
      .populate('exchangeSession', 'skillName status scheduledDate scheduledTime')
      .sort({ createdAt: -1 })
      .limit(30)
      .lean();

    return res.status(200).json({
      success: true,
      count: rooms.length,
      rooms,
    });
  } catch (error) {
    console.error('[Get Video Rooms History Error]', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to retrieve video session history.',
      error: error.message,
    });
  }
};

/**
 * @route   GET /api/video-rooms/:roomId
 * @desc    Verify access & fetch VideoRoom metadata + Jitsi config
 * @access  Private
 */
export const getVideoRoom = async (req, res) => {
  try {
    const room = await VideoRoom.findOne({ roomId: req.params.roomId })
      .populate('host', 'fullName email department avatar')
      .populate('invitedUser', 'fullName email department avatar')
      .populate('studyGroup', 'name groupType joinCode department')
      .populate('exchangeSession', 'skillName status scheduledDate scheduledTime teacher learner')
      .populate('activeParticipants.user', 'fullName email department');

    if (!room) {
      return res.status(404).json({
        success: false,
        message: 'Video room not found.',
      });
    }

    const auth = await authorizeVideoRoomAccess(room, req.user._id);
    if (!auth.allowed) {
      return res.status(403).json({
        success: false,
        message: auth.reason,
      });
    }

    // Check if ringing call has expired
    if (room.status === 'ringing' && room.expiresAt && new Date() > new Date(room.expiresAt)) {
      const missedRoom = await markCallAsMissed(room.roomId);
      if (missedRoom) {
        return res.status(200).json({
          success: true,
          room: formatRoomResponse(missedRoom, req.user, auth, false),
        });
      }
    }

    const canIncludeJitsi = room.status === 'active';
    return res.status(200).json({
      success: true,
      room: formatRoomResponse(room, req.user, auth, canIncludeJitsi),
    });
  } catch (error) {
    console.error('[Get Video Room Error]', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to load video room.',
      error: error.message,
    });
  }
};

/**
 * @route   GET /api/video-rooms/:roomId/records
 * @desc    Retrieve persisted Meeting, CallSession, and MeetingParticipant records for a room
 * @access  Private (Authorized participants only)
 */
export const getVideoRoomRecords = async (req, res) => {
  try {
    const room = await VideoRoom.findOne({ roomId: req.params.roomId }).select('-jitsiRoomName');
    if (!room) {
      return res.status(404).json({ success: false, message: 'Video room not found.' });
    }

    const auth = await authorizeVideoRoomAccess(room, req.user._id);
    if (!auth.allowed) {
      return res.status(403).json({ success: false, message: auth.reason });
    }

    const [meeting, callSession, participants] = await Promise.all([
      Meeting.findOne({ roomId: room.roomId })
        .populate('createdBy', 'fullName email')
        .populate('participants', 'fullName email department')
        .lean(),
      CallSession.findOne({ roomId: room.roomId })
        .populate('callerId', 'fullName email')
        .populate('receiverId', 'fullName email')
        .lean(),
      MeetingParticipant.find({ roomId: room.roomId })
        .populate('userId', 'fullName email department')
        .sort({ joinedAt: 1 })
        .lean(),
    ]);

    return res.status(200).json({
      success: true,
      room,
      meeting,
      callSession,
      participants,
    });
  } catch (error) {
    console.error('[Get Video Room Records Error]', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to fetch meeting records.',
    });
  }
};

/**
 * @route   POST /api/video-rooms/:roomId/join
 * @desc    Record participant joining/rejoining an active VideoRoom
 * @access  Private (Authorized participants only)
 */
export const joinVideoRoom = async (req, res) => {
  try {
    const room = await VideoRoom.findOne({ roomId: req.params.roomId })
      .populate('host', 'fullName email department avatar')
      .populate('invitedUser', 'fullName email department avatar')
      .populate('studyGroup', 'name groupType joinCode department');

    if (!room) {
      return res.status(404).json({ success: false, message: 'Video room not found.' });
    }

    const auth = await authorizeVideoRoomAccess(room, req.user._id);
    if (!auth.allowed) {
      return res.status(403).json({ success: false, message: auth.reason });
    }

    if (['ended', 'declined', 'missed'].includes(room.status)) {
      return res.status(400).json({
        success: false,
        message: `This video session has already ${room.status}.`,
      });
    }

    if (room.status === 'ringing') {
      return res.status(409).json({
        success: false,
        status: 'ringing',
        message: 'Waiting for the invited student to accept the call before joining.',
      });
    }

    const userIdStr = req.user._id.toString();
    clearRoomDisconnectTimer(userIdStr, room.roomId);

    const now = new Date();
    const alreadyActive = room.activeParticipants.some(
      (p) => p.user.toString() === userIdStr
    );

    // Ensure a Meeting record exists for this room (supports rooms created via exchange_session)
    let meetingId = room.meetingId;
    if (!meetingId) {
      const ids = Meeting.generateMeetingIdentifiers(room.studyGroup?.joinCode || '');
      meetingId = ids.meetingId;
      room.meetingId = meetingId;
      room.meetingCode = room.meetingCode || ids.meetingCode;
      await Meeting.create({
        meetingId,
        roomId: room.roomId,
        meetingCode: room.meetingCode,
        meetingName: room.title,
        createdBy: room.host._id || room.host,
        studyGroup: room.studyGroup?._id || room.studyGroup || null,
        participants: [req.user._id],
        meetingType:
          room.roomType === 'study_group'
            ? 'group'
            : room.roomType === 'exchange_session'
            ? 'exchange_session'
            : 'one_to_one',
        status: 'active',
        startTime: room.startedAt || now,
      });
    } else {
      await Meeting.findOneAndUpdate(
        { meetingId },
        { $addToSet: { participants: req.user._id } }
      );
    }

    if (!alreadyActive) {
      room.activeParticipants.push({ user: req.user._id, joinedAt: now });
      room.participantLogs.push({ user: req.user._id, joinedAt: now, leftAt: null });
      await room.save();

      const existingOpenParticipant = await MeetingParticipant.findOne({
        roomId: room.roomId,
        userId: req.user._id,
        leftAt: null,
      });
      if (!existingOpenParticipant) {
        await MeetingParticipant.create({
          meetingId,
          roomId: room.roomId,
          userId: req.user._id,
          joinedAt: now,
        });
      }
    } else if (room.isModified('meetingId')) {
      await room.save();
    }

    await room.populate('activeParticipants.user', 'fullName email department');

    const joinPayload = {
      roomId: room.roomId,
      meetingId,
      user: { _id: req.user._id, fullName: req.user.fullName },
      activeCount: room.activeParticipants.length,
    };
    emitToRoom(room.roomId, 'video:participant-joined', joinPayload);
    emitToRoom(room.roomId, 'meeting:participant-joined', joinPayload);

    return res.status(200).json({
      success: true,
      message: 'Joined video room.',
      room: formatRoomResponse(room, req.user, auth, true),
    });
  } catch (error) {
    console.error('[Join Video Room Error]', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to join video room.',
      error: error.message,
    });
  }
};

/**
 * @route   POST /api/video-rooms/:roomId/leave
 * @desc    Record participant leaving without ending the room (allows rejoin)
 * @access  Private (Authorized participants only)
 */
export const leaveVideoRoom = async (req, res) => {
  try {
    const room = await VideoRoom.findOne({ roomId: req.params.roomId });

    if (!room) {
      return res.status(404).json({ success: false, message: 'Video room not found.' });
    }

    const auth = await authorizeVideoRoomAccess(room, req.user._id);
    if (!auth.allowed) {
      return res.status(403).json({ success: false, message: auth.reason });
    }

    const userIdStr = req.user._id.toString();
    clearRoomDisconnectTimer(userIdStr, room.roomId);

    const wasActive = room.activeParticipants.some(
      (p) => p.user.toString() === userIdStr
    );

    if (!wasActive) {
      return res.status(200).json({
        success: true,
        alreadyLeft: true,
        message: 'Already left video room.',
      });
    }

    const now = new Date();
    room.activeParticipants = room.activeParticipants.filter(
      (p) => p.user.toString() !== userIdStr
    );

    // Close the latest open participant log for this user
    for (let i = room.participantLogs.length - 1; i >= 0; i--) {
      const log = room.participantLogs[i];
      if (log.user.toString() === userIdStr && !log.leftAt) {
        log.leftAt = now;
        break;
      }
    }

    await room.save();

    const openRecord = await MeetingParticipant.findOne({
      roomId: room.roomId,
      userId: req.user._id,
      leftAt: null,
    }).sort({ joinedAt: -1 });
    if (openRecord) {
      openRecord.leftAt = now;
      openRecord.durationSeconds = computeDurationSeconds(openRecord.joinedAt, now);
      await openRecord.save();
    }

    const leftPayload = {
      roomId: room.roomId,
      meetingId: room.meetingId,
      userId: req.user._id,
      fullName: req.user.fullName,
      activeCount: room.activeParticipants.length,
    };
    emitToRoom(room.roomId, 'video:participant-left', leftPayload);
    emitToRoom(room.roomId, 'meeting:participant-left', leftPayload);

    return res.status(200).json({
      success: true,
      message: 'Left video room. You can rejoin while the session remains active.',
    });
  } catch (error) {
    console.error('[Leave Video Room Error]', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to leave video room.',
      error: error.message,
    });
  }
};

/**
 * @route   POST /api/video-rooms/:roomId/end
 * @desc    End a video call/room for all participants
 * @access  Private (Any participant in 1-on-1; Host or Group Admin in study_group)
 */
export const endVideoRoom = async (req, res) => {
  try {
    const room = await VideoRoom.findOne({ roomId: req.params.roomId });

    if (!room) {
      return res.status(404).json({ success: false, message: 'Video room not found.' });
    }

    const auth = await authorizeVideoRoomAccess(room, req.user._id);
    if (!auth.allowed) {
      return res.status(403).json({ success: false, message: auth.reason });
    }

    if (room.roomType === 'study_group' && !auth.isAdmin) {
      return res.status(403).json({
        success: false,
        message: 'Only a group administrator can end a group video class for everyone.',
      });
    }

    if (room.status === 'ended') {
      return res.status(200).json({
        success: true,
        message: 'Video session has already ended.',
      });
    }

    clearCallRingTimer(room.roomId);

    const now = new Date();
    const duration = computeDurationSeconds(room.startedAt || room.createdAt, now);
    room.status = 'ended';
    room.endedAt = now;
    room.endedBy = req.user._id;
    room.duration = duration;
    room.activeParticipants = [];
    for (const log of room.participantLogs) {
      if (!log.leftAt) {
        log.leftAt = now;
      }
    }

    await room.save();

    const openParticipants = await MeetingParticipant.find({
      roomId: room.roomId,
      leftAt: null,
    });
    await Promise.all([
      CallSession.findOneAndUpdate(
        { roomId: room.roomId },
        { $set: { status: 'ended', endedAt: now, duration } }
      ),
      Meeting.findOneAndUpdate(
        { roomId: room.roomId },
        { $set: { status: 'ended', endTime: now, duration } }
      ),
      ...openParticipants.map((mp) => {
        mp.leftAt = now;
        mp.durationSeconds = computeDurationSeconds(mp.joinedAt, now);
        return mp.save();
      }),
    ]);

    const endedPayload = {
      roomId: room.roomId,
      meetingId: room.meetingId,
      groupId: room.studyGroup || undefined,
      endedBy: { _id: req.user._id, fullName: req.user.fullName },
      endedAt: now.toISOString(),
      duration,
    };

    emitToRoom(room.roomId, 'video:call-ended', endedPayload);
    emitToRoom(room.roomId, 'call:ended', endedPayload);
    emitToRoom(room.roomId, 'meeting:ended', endedPayload);

    // Notify invited user/host/group directly in case they haven't joined the room socket channel yet
    if (room.host) {
      emitToUser(room.host, 'video:call-ended', endedPayload);
      emitToUser(room.host, 'call:ended', endedPayload);
    }
    if (room.invitedUser) {
      emitToUser(room.invitedUser, 'video:call-ended', endedPayload);
      emitToUser(room.invitedUser, 'call:ended', endedPayload);
    }
    if (room.studyGroup) {
      emitToGroup(room.studyGroup, 'meeting:ended', endedPayload);
    }

    return res.status(200).json({
      success: true,
      message: 'Video session ended successfully.',
      roomId: room.roomId,
      endedAt: room.endedAt,
      duration,
    });
  } catch (error) {
    console.error('[End Video Room Error]', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to end video session.',
      error: error.message,
    });
  }
};
