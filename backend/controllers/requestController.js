import ExchangeRequest from '../models/ExchangeRequest.js';
import Skill from '../models/Skill.js';
import User from '../models/User.js';
import Session from '../models/Session.js';
import Notification from '../models/Notification.js';
import VideoRoom from '../models/VideoRoom.js';
import { emitToUser, emitToRoom } from '../utils/socketService.js';

const escapeRegex = (str) => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * @route   GET /api/requests
 * @desc    Get incoming and outgoing exchange requests for authenticated student
 * @access  Private
 */
export const getRequests = async (req, res) => {
  try {
    const { type = 'all', status } = req.query;
    const userId = req.user._id;

    const query = {};
    if (type === 'incoming') {
      query.recipient = userId;
    } else if (type === 'outgoing') {
      query.requester = userId;
    } else {
      query.$or = [{ requester: userId }, { recipient: userId }];
    }

    if (status && status !== 'all') {
      query.status = status;
    }

    const requests = await ExchangeRequest.find(query)
      .populate('requester', 'fullName collegeName department currentSemester avatar skillCredits')
      .populate('recipient', 'fullName collegeName department currentSemester avatar skillCredits')
      .populate('skill', 'name category proficiency creditsPerHour expectedDuration')
      .sort({ createdAt: -1 });

    return res.status(200).json({
      success: true,
      requests,
    });
  } catch (error) {
    console.error('[Get Requests Error]', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to retrieve exchange requests.',
      error: error.message,
    });
  }
};

/**
 * @route   POST /api/requests
 * @desc    Submit a new skill exchange request
 * @access  Private
 */
export const createRequest = async (req, res) => {
  try {
    const {
      recipientId,
      skillId,
      skillName,
      skillOfferedInReturn,
      message,
      suggestedDate,
      suggestedTime,
      durationHours = 1,
    } = req.body;

    const requesterId = req.user._id;

    if (!recipientId || (!skillId && !skillName) || !message || !suggestedDate || !suggestedTime) {
      return res.status(400).json({
        success: false,
        message: 'Please provide recipient, skill, message, and suggested date & time.',
      });
    }

    // 1. Prevent sending request to oneself
    if (recipientId.toString() === requesterId.toString()) {
      return res.status(400).json({
        success: false,
        message: 'You cannot send a skill exchange request to yourself.',
      });
    }

    // 2. Validate recipient
    const recipient = await User.findById(recipientId);
    if (!recipient || !recipient.isActive) {
      return res.status(404).json({
        success: false,
        message: 'Recipient student profile not found.',
      });
    }

    // 3. Validate skill (by ID, Skill doc name, or recipient's profile skillsOffered)
    let skill = null;
    let resolvedSkillName = (skillName || '').trim();
    if (skillId) {
      skill = await Skill.findById(skillId);
    }
    if (!skill && resolvedSkillName) {
      const nameRegex = new RegExp(`^${escapeRegex(resolvedSkillName)}$`, 'i');
      skill = await Skill.findOne({
        name: nameRegex,
        user: recipientId,
        isActive: true,
      });
      if (!skill) {
        skill = await Skill.findOne({ name: nameRegex, isActive: true });
      }
    }

    let hasProfileSkill = false;
    if ((!skill || !skill.isActive) && resolvedSkillName) {
      const matchedOffered = (recipient.skillsOffered || []).find(
        (s) => s.toLowerCase().trim() === resolvedSkillName.toLowerCase()
      );
      if (matchedOffered) {
        hasProfileSkill = true;
        resolvedSkillName = matchedOffered.trim();
        skill = null;
      }
    }

    if ((!skill || !skill.isActive) && !hasProfileSkill) {
      return res.status(404).json({
        success: false,
        message: 'Selected skill is not currently available.',
      });
    }

    const finalSkillName = skill ? skill.name : resolvedSkillName;
    const creditsRate = skill ? (skill.creditsPerHour || 10) : 10;

    // 4. Prevent duplicate active pending requests
    const duplicateQuery = {
      requester: requesterId,
      recipient: recipientId,
      status: 'Pending',
      ...(skill ? { skill: skill._id } : { skillName: finalSkillName }),
    };
    const existingActiveRequest = await ExchangeRequest.findOne(duplicateQuery);

    if (existingActiveRequest) {
      return res.status(409).json({
        success: false,
        message: 'You already have an active pending request with this student for this skill.',
      });
    }

    // 5. Check if requester has sufficient credits
    const duration = parseFloat(durationHours) || 1;
    const requiredCredits = Math.round(duration * creditsRate);

    if (req.user.skillCredits < requiredCredits) {
      return res.status(400).json({
        success: false,
        message: `Insufficient Skill Credits. You need ${requiredCredits} credits for a ${duration}-hour session, but you currently have ${req.user.skillCredits} credits.`,
      });
    }

    const request = new ExchangeRequest({
      requester: requesterId,
      recipient: recipientId,
      skill: skill ? skill._id : null,
      skillName: finalSkillName,
      skillOfferedInReturn: (skillOfferedInReturn || '').trim(),
      message: message.trim(),
      suggestedDate: new Date(suggestedDate),
      suggestedTime: suggestedTime.trim(),
      durationHours: duration,
      creditsRate,
      status: 'Pending',
    });

    await request.save();

    // 6. Notify recipient
    try {
      const notif = await Notification.create({
        recipient: recipientId,
        sender: requesterId,
        type: 'request_received',
        title: 'New Skill Exchange Request! 🤝',
        message: `${req.user.fullName} requested to learn "${finalSkillName}" from you.`,
        link: '/dashboard',
        metadata: { requestId: request._id, skillName: finalSkillName },
      });
      emitToUser(recipientId, 'notification:new', notif);
    } catch (notifErr) {
      console.warn('[Request Notification Warning]', notifErr.message);
    }

    emitToUser(recipientId, 'request:updated', {
      requestId: request._id,
      status: 'Pending',
      skillName: finalSkillName,
    });

    return res.status(201).json({
      success: true,
      message: 'Exchange request submitted successfully! Awaiting response from peer.',
      request,
    });
  } catch (error) {
    console.error('[Create Request Error]', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to create exchange request.',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined,
    });
  }
};

/**
 * @route   PATCH /api/requests/:id/accept
 * @desc    Accept exchange request & automatically schedule session + video room
 * @access  Private (Recipient only)
 */
export const acceptRequest = async (req, res) => {
  try {
    const request = await ExchangeRequest.findById(req.params.id)
      .populate('requester', 'fullName email skillCredits')
      .populate('recipient', 'fullName email skillCredits');

    if (!request) {
      return res.status(404).json({
        success: false,
        message: 'Exchange request not found.',
      });
    }

    if (request.recipient._id.toString() !== req.user._id.toString()) {
      return res.status(403).json({
        success: false,
        message: 'Unauthorized. Only the recipient student can accept this request.',
      });
    }

    if (request.status !== 'Pending') {
      return res.status(400).json({
        success: false,
        message: `This request has already been ${request.status.toLowerCase()}.`,
      });
    }

    // Verify learner still has enough credits before accepting
    const totalCredits = Math.round(request.durationHours * request.creditsRate);
    if (request.requester.skillCredits < totalCredits) {
      return res.status(400).json({
        success: false,
        message: `Learner currently has insufficient credits (${request.requester.skillCredits} available, ${totalCredits} required). Request cannot be scheduled.`,
      });
    }

    request.status = 'Accepted';
    await request.save();

    // Automatically create a learning session
    const session = new Session({
      exchangeRequest: request._id,
      teacher: req.user._id, // recipient is the teacher
      learner: request.requester._id, // requester is the learner
      skillName: request.skillName,
      scheduledDate: request.suggestedDate,
      scheduledTime: request.suggestedTime,
      durationHours: request.durationHours,
      creditsAmount: totalCredits,
      status: 'Upcoming',
      meetPlatform: 'SkillSwap Live Video (Jitsi)',
      notes: `Exchange topic: ${request.skillName}. Accepted on ${new Date().toLocaleDateString()}.`,
    });

    await session.save();

    // Provision a dedicated authorized VideoRoom for this exchange session
    const { roomId, jitsiRoomName } = VideoRoom.generateIdentifiers();
    const videoRoom = await VideoRoom.create({
      roomId,
      jitsiRoomName,
      title: `${request.skillName} — Peer Session`,
      roomType: 'exchange_session',
      host: req.user._id,
      invitedUser: request.requester._id,
      exchangeSession: session._id,
      allowedParticipants: [req.user._id, request.requester._id],
      status: 'active',
      startedAt: new Date(),
    });

    session.videoRoom = videoRoom._id;
    session.roomId = videoRoom.roomId;
    session.meetingLink = `/room/${videoRoom.roomId}`;
    await session.save();

    // Notify requester (learner)
    try {
      const notif = await Notification.create({
        recipient: request.requester._id,
        sender: req.user._id,
        type: 'request_accepted',
        title: 'Exchange Request Accepted! 🎉',
        message: `${req.user.fullName} accepted your request for "${request.skillName}". Your live video room is ready!`,
        link: session.meetingLink,
        metadata: {
          requestId: request._id,
          sessionId: session._id,
          roomId: videoRoom.roomId,
        },
      });
      emitToUser(request.requester._id, 'notification:new', notif);
    } catch (notifErr) {
      console.warn('[Notification Warning]', notifErr.message);
    }

    emitToUser(request.requester._id, 'video:session-room-ready', {
      sessionId: session._id,
      roomId: videoRoom.roomId,
      skillName: request.skillName,
      teacherName: req.user.fullName,
    });
    emitToUser(request.requester._id, 'request:updated', {
      requestId: request._id,
      status: 'Accepted',
      sessionId: session._id,
    });
    emitToUser(request.requester._id, 'session:updated', {
      sessionId: session._id,
      status: 'Upcoming',
    });

    return res.status(200).json({
      success: true,
      message: 'Request accepted and live video session created successfully!',
      request,
      session,
      roomId: videoRoom.roomId,
    });
  } catch (error) {
    console.error('[Accept Request Error]', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to accept exchange request.',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined,
    });
  }
};

/**
 * @route   PATCH /api/requests/:id/reject
 * @desc    Reject exchange request
 * @access  Private (Recipient only)
 */
export const rejectRequest = async (req, res) => {
  try {
    const { reason = 'Scheduling conflict or unavailable at suggested time.' } = req.body;
    const request = await ExchangeRequest.findById(req.params.id);

    if (!request) {
      return res.status(404).json({
        success: false,
        message: 'Exchange request not found.',
      });
    }

    if (request.recipient.toString() !== req.user._id.toString()) {
      return res.status(403).json({
        success: false,
        message: 'Unauthorized. Only the recipient student can reject this request.',
      });
    }

    if (request.status !== 'Pending') {
      return res.status(400).json({
        success: false,
        message: `This request is already ${request.status.toLowerCase()}.`,
      });
    }

    request.status = 'Rejected';
    request.rejectionReason = reason.trim();
    await request.save();

    // Notify requester
    try {
      const notif = await Notification.create({
        recipient: request.requester,
        sender: req.user._id,
        type: 'request_rejected',
        title: 'Exchange Request Update',
        message: `${req.user.fullName} was unable to accept your request for "${request.skillName}".`,
        link: '/dashboard',
        metadata: { requestId: request._id },
      });
      emitToUser(request.requester, 'notification:new', notif);
    } catch (notifErr) {
      console.warn('[Notification Warning]', notifErr.message);
    }

    emitToUser(request.requester, 'request:updated', {
      requestId: request._id,
      status: 'Rejected',
    });

    return res.status(200).json({
      success: true,
      message: 'Exchange request declined.',
      request,
    });
  } catch (error) {
    console.error('[Reject Request Error]', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to reject request.',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined,
    });
  }
};

/**
 * @route   PATCH /api/requests/:id/cancel
 * @desc    Cancel exchange request
 * @access  Private (Requester or Recipient)
 */
export const cancelRequest = async (req, res) => {
  try {
    const request = await ExchangeRequest.findById(req.params.id);

    if (!request) {
      return res.status(404).json({
        success: false,
        message: 'Exchange request not found.',
      });
    }

    const userId = req.user._id.toString();
    const isRequester = request.requester.toString() === userId;
    const isRecipient = request.recipient.toString() === userId;

    if (!isRequester && !isRecipient) {
      return res.status(403).json({
        success: false,
        message: 'Unauthorized. You are not a participant in this request.',
      });
    }

    if (request.status === 'Cancelled' || request.status === 'Completed') {
      return res.status(400).json({
        success: false,
        message: `Request is already ${request.status.toLowerCase()}.`,
      });
    }

    request.status = 'Cancelled';
    await request.save();

    // Also cancel any associated upcoming/rescheduled session and close its VideoRoom
    const cancelledSession = await Session.findOneAndUpdate(
      { exchangeRequest: request._id, status: { $in: ['Upcoming', 'Rescheduled'] } },
      { status: 'Cancelled', cancelledAt: new Date(), cancellationReason: 'Exchange request cancelled by participant.' },
      { new: true }
    );

    if (cancelledSession) {
      const rooms = await VideoRoom.find({
        status: { $in: ['ringing', 'active'] },
        $or: [{ exchangeSession: cancelledSession._id }, ...(cancelledSession.videoRoom ? [{ _id: cancelledSession.videoRoom }] : [])],
      });
      const now = new Date();
      for (const room of rooms) {
        room.status = 'ended';
        room.endedAt = now;
        room.endedBy = req.user._id;
        room.activeParticipants = [];
        await room.save();
        emitToRoom(room.roomId, 'video:call-ended', {
          roomId: room.roomId,
          endedBy: { _id: req.user._id, fullName: req.user.fullName },
          endedAt: now.toISOString(),
        });
      }
    }

    const otherUserId = isRequester ? request.recipient : request.requester;
    emitToUser(otherUserId, 'request:updated', {
      requestId: request._id,
      status: 'Cancelled',
    });

    return res.status(200).json({
      success: true,
      message: 'Exchange request cancelled successfully.',
      request,
    });
  } catch (error) {
    console.error('[Cancel Request Error]', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to cancel exchange request.',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined,
    });
  }
};
