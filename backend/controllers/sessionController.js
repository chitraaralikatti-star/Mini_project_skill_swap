import crypto from 'crypto';
import mongoose from 'mongoose';
import Session from '../models/Session.js';
import User from '../models/User.js';
import CreditTransaction from '../models/CreditTransaction.js';
import ExchangeRequest from '../models/ExchangeRequest.js';
import Notification from '../models/Notification.js';
import VideoRoom from '../models/VideoRoom.js';
import { emitToUser, emitToRoom } from '../utils/socketService.js';

/**
 * Close any active/ringing VideoRoom linked to a completed or cancelled session
 * and broadcast video:call-ended to connected participants.
 */
async function terminateSessionVideoRooms(session, actorUser) {
  const roomQuery = {
    status: { $in: ['ringing', 'active'] },
    $or: [{ exchangeSession: session._id }],
  };
  if (session.videoRoom) {
    roomQuery.$or.push({ _id: session.videoRoom });
  }

  const rooms = await VideoRoom.find(roomQuery);
  if (!rooms.length) return [];

  const now = new Date();
  const endedRoomIds = [];

  for (const room of rooms) {
    room.status = 'ended';
    room.endedAt = now;
    room.endedBy = actorUser._id;
    room.activeParticipants = [];
    for (const log of room.participantLogs) {
      if (!log.leftAt) {
        log.leftAt = now;
      }
    }
    await room.save();
    endedRoomIds.push(room.roomId);

    const payload = {
      roomId: room.roomId,
      sessionId: session._id,
      endedBy: { _id: actorUser._id, fullName: actorUser.fullName },
      endedAt: now.toISOString(),
      reason: `Session ${session.status.toLowerCase()}`,
    };
    emitToRoom(room.roomId, 'video:call-ended', payload);
    emitToUser(session.teacher, 'video:call-ended', payload);
    emitToUser(session.learner, 'video:call-ended', payload);
  }

  return endedRoomIds;
}

/**
 * @route   GET /api/sessions
 * @desc    Get user's learning and teaching sessions
 * @access  Private
 */
export const getSessions = async (req, res) => {
  try {
    const { status, role } = req.query;
    const userId = req.user._id;

    const query = {};

    if (role === 'teacher') {
      query.teacher = userId;
    } else if (role === 'learner') {
      query.learner = userId;
    } else {
      query.$or = [{ teacher: userId }, { learner: userId }];
    }

    if (status && status !== 'all') {
      query.status = status;
    }

    const sessions = await Session.find(query)
      .populate('teacher', 'fullName collegeName department currentSemester avatar email')
      .populate('learner', 'fullName collegeName department currentSemester avatar email')
      .sort({ scheduledDate: -1, createdAt: -1 });

    return res.status(200).json({
      success: true,
      sessions,
    });
  } catch (error) {
    console.error('[Get Sessions Error]', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to retrieve sessions.',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined,
    });
  }
};

/**
 * @route   GET /api/sessions/:id
 * @desc    Get specific session details
 * @access  Private
 */
export const getSessionById = async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid session ID.' });
    }

    const session = await Session.findById(req.params.id)
      .populate('teacher', 'fullName collegeName department currentSemester avatar email')
      .populate('learner', 'fullName collegeName department currentSemester avatar email')
      .populate('exchangeRequest');

    if (!session) {
      return res.status(404).json({
        success: false,
        message: 'Session not found.',
      });
    }

    const userId = req.user._id.toString();
    const isTeacher = session.teacher._id.toString() === userId;
    const isLearner = session.learner._id.toString() === userId;

    if (!isTeacher && !isLearner) {
      return res.status(403).json({
        success: false,
        message: 'Unauthorized. You are not a participant in this session.',
      });
    }

    return res.status(200).json({
      success: true,
      session,
    });
  } catch (error) {
    console.error('[Get Session By ID Error]', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to retrieve session.',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined,
    });
  }
};

/**
 * @route   PATCH /api/sessions/:id/complete
 * @desc    Complete a session & settle credit ledger atomically (with CAS lock + rollback)
 * @access  Private (Teacher or Learner can trigger completion verification)
 */
export const completeSession = async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid session ID.' });
    }

    const session = await Session.findById(req.params.id);

    if (!session) {
      return res.status(404).json({
        success: false,
        message: 'Session not found.',
      });
    }

    const userId = req.user._id.toString();
    const isTeacher = session.teacher.toString() === userId;
    const isLearner = session.learner.toString() === userId;

    if (!isTeacher && !isLearner) {
      return res.status(403).json({
        success: false,
        message: 'Unauthorized. You are not a participant in this session.',
      });
    }

    if (session.status === 'Completed') {
      return res.status(400).json({
        success: false,
        message: 'This session has already been completed and settled.',
      });
    }

    if (session.status === 'Cancelled') {
      return res.status(400).json({
        success: false,
        message: 'Cannot complete a cancelled session. Credits cannot be transferred.',
      });
    }

    // Check if ledger transactions already exist for this session
    const existingTx = await CreditTransaction.findOne({ relatedSession: session._id });
    if (existingTx) {
      return res.status(409).json({
        success: false,
        message: 'Duplicate settlement prevented: Credits have already been transferred for this session.',
      });
    }

    // Atomic CAS claim: only one concurrent request can transition Upcoming/Rescheduled -> Completed
    const completedAt = new Date();
    const claimedPrevious = await Session.findOneAndUpdate(
      {
        _id: session._id,
        status: { $in: ['Upcoming', 'Rescheduled'] },
      },
      {
        $set: { status: 'Completed', completedAt },
      },
      { new: false }
    );

    if (!claimedPrevious) {
      return res.status(409).json({
        success: false,
        message: 'Duplicate settlement prevented: Session has already been completed or cancelled.',
      });
    }

    const credits = claimedPrevious.creditsAmount;
    const teacherId = claimedPrevious.teacher;
    const learnerId = claimedPrevious.learner;

    const restoreSessionStatus = async () => {
      await Session.findByIdAndUpdate(session._id, {
        $set: { status: claimedPrevious.status, completedAt: null },
      }).catch((e) => console.error('[Rollback Session Status Error]', e.message));
    };

    // Financial check: Atomic deduction with balance guard (prevent negative balance)
    const updatedLearner = await User.findOneAndUpdate(
      { _id: learnerId, skillCredits: { $gte: credits } },
      { $inc: { skillCredits: -credits } },
      { new: true }
    );

    if (!updatedLearner) {
      await restoreSessionStatus();
      return res.status(400).json({
        success: false,
        message: `Learner has insufficient Skill Credits to settle this session (${credits} credits required).`,
      });
    }

    // Credit the teacher
    let updatedTeacher;
    try {
      updatedTeacher = await User.findByIdAndUpdate(
        teacherId,
        { $inc: { skillCredits: credits } },
        { new: true }
      );
      if (!updatedTeacher) {
        throw new Error('Teacher user account not found.');
      }
    } catch (teacherErr) {
      await User.findByIdAndUpdate(learnerId, { $inc: { skillCredits: credits } }).catch(() => {});
      await restoreSessionStatus();
      throw teacherErr;
    }

    // Generate unique immutable transaction reference IDs
    const learnerRef = `TX-PAY-${Date.now()}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
    const teacherRef = `TX-EARN-${Date.now()}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;

    // Create immutable ledger records (guarded by unique partial index on relatedSession+user+type)
    try {
      await CreditTransaction.create([
        {
          user: learnerId,
          amount: -credits,
          type: 'session_payment',
          description: `Payment for learning session: ${claimedPrevious.skillName}`,
          balanceAfter: updatedLearner.skillCredits,
          referenceId: learnerRef,
          relatedSession: session._id,
          relatedUser: teacherId,
        },
        {
          user: teacherId,
          amount: credits,
          type: 'session_earning',
          description: `Reward for teaching session: ${claimedPrevious.skillName}`,
          balanceAfter: updatedTeacher.skillCredits,
          referenceId: teacherRef,
          relatedSession: session._id,
          relatedUser: learnerId,
        },
      ]);
    } catch (txError) {
      // Full compensating rollback on ledger insert failure
      await User.findByIdAndUpdate(teacherId, { $inc: { skillCredits: -credits } }).catch(() => {});
      await User.findByIdAndUpdate(learnerId, { $inc: { skillCredits: credits } }).catch(() => {});
      await restoreSessionStatus();

      if (txError.code === 11000) {
        return res.status(409).json({
          success: false,
          message: 'Duplicate settlement prevented: Credits have already been transferred for this session.',
        });
      }
      throw txError;
    }

    const updatedSession = await Session.findById(session._id);

    // Update associated exchange request
    if (updatedSession?.exchangeRequest) {
      await ExchangeRequest.findByIdAndUpdate(updatedSession.exchangeRequest, { status: 'Completed' });
    }

    // Terminate any linked live VideoRoom for this session
    let endedRoomIds = [];
    try {
      endedRoomIds = await terminateSessionVideoRooms(updatedSession, req.user);
    } catch (roomErr) {
      console.warn('[VideoRoom Cleanup Warning]', roomErr.message);
    }

    // Send notifications to both participants
    try {
      const createdNotifs = await Notification.create([
        {
          recipient: teacherId,
          sender: learnerId,
          type: 'credit_earned',
          title: 'Skill Credits Earned! 🪙',
          message: `You earned +${credits} credits for teaching "${updatedSession.skillName}". New balance: ${updatedTeacher.skillCredits} credits.`,
          link: '/dashboard',
          metadata: { sessionId: updatedSession._id, creditsAmount: credits },
        },
        {
          recipient: learnerId,
          sender: teacherId,
          type: 'credit_spent',
          title: 'Session Completed 🎓',
          message: `Completed "${updatedSession.skillName}". -${credits} credits transferred. Remaining balance: ${updatedLearner.skillCredits} credits.`,
          link: '/dashboard',
          metadata: { sessionId: updatedSession._id, creditsAmount: credits },
        },
      ]);
      emitToUser(teacherId, 'notification:new', createdNotifs[0]);
      emitToUser(learnerId, 'notification:new', createdNotifs[1]);
    } catch (notifErr) {
      console.warn('[Notification Error]', notifErr.message);
    }

    // Real-time wallet & session sync
    emitToUser(teacherId, 'wallet:updated', { skillCredits: updatedTeacher.skillCredits });
    emitToUser(learnerId, 'wallet:updated', { skillCredits: updatedLearner.skillCredits });
    emitToUser(teacherId, 'session:updated', {
      sessionId: updatedSession._id,
      status: 'Completed',
      endedRoomIds,
    });
    emitToUser(learnerId, 'session:updated', {
      sessionId: updatedSession._id,
      status: 'Completed',
      endedRoomIds,
    });

    return res.status(200).json({
      success: true,
      message: `Session successfully completed! ${credits} credits transferred from learner to teacher.`,
      session: updatedSession,
      endedRoomIds,
      settlement: {
        creditsAmount: credits,
        teacherNewBalance: updatedTeacher.skillCredits,
        learnerNewBalance: updatedLearner.skillCredits,
        learnerReferenceId: learnerRef,
        teacherReferenceId: teacherRef,
      },
    });
  } catch (error) {
    console.error('[Complete Session Error]', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to complete session.',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined,
    });
  }
};

/**
 * @route   PATCH /api/sessions/:id/reschedule
 * @desc    Reschedule session date and time
 * @access  Private
 */
export const rescheduleSession = async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid session ID.' });
    }

    const { scheduledDate, scheduledTime } = req.body;

    if (!scheduledDate || !scheduledTime || !scheduledTime.toString().trim()) {
      return res.status(400).json({
        success: false,
        message: 'Please provide new scheduled date and time.',
      });
    }

    const parsedDate = new Date(scheduledDate);
    if (isNaN(parsedDate.getTime())) {
      return res.status(400).json({
        success: false,
        message: 'Invalid scheduled date format.',
      });
    }

    const session = await Session.findById(req.params.id);

    if (!session) {
      return res.status(404).json({
        success: false,
        message: 'Session not found.',
      });
    }

    const userId = req.user._id.toString();
    const isTeacher = session.teacher.toString() === userId;
    const isLearner = session.learner.toString() === userId;

    if (!isTeacher && !isLearner) {
      return res.status(403).json({
        success: false,
        message: 'Unauthorized. You are not a participant in this session.',
      });
    }

    if (session.status === 'Completed' || session.status === 'Cancelled') {
      return res.status(400).json({
        success: false,
        message: `Cannot reschedule a ${session.status.toLowerCase()} session.`,
      });
    }

    session.scheduledDate = parsedDate;
    session.scheduledTime = scheduledTime.toString().trim();
    session.status = 'Rescheduled';
    await session.save();

    // Notify other participant
    const otherUserId = isTeacher ? session.learner : session.teacher;
    try {
      const notif = await Notification.create({
        recipient: otherUserId,
        sender: req.user._id,
        type: 'session_rescheduled',
        title: 'Session Rescheduled ⏰',
        message: `${req.user.fullName} rescheduled your session for "${session.skillName}" to ${parsedDate.toLocaleDateString()} at ${session.scheduledTime}.`,
        link: '/dashboard',
        metadata: { sessionId: session._id },
      });
      emitToUser(otherUserId, 'notification:new', notif);
    } catch (notifErr) {
      console.warn('[Notification Error]', notifErr.message);
    }

    emitToUser(otherUserId, 'session:updated', {
      sessionId: session._id,
      status: 'Rescheduled',
      scheduledDate: session.scheduledDate,
      scheduledTime: session.scheduledTime,
    });

    return res.status(200).json({
      success: true,
      message: 'Session rescheduled successfully.',
      session,
    });
  } catch (error) {
    console.error('[Reschedule Session Error]', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to reschedule session.',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined,
    });
  }
};

/**
 * @route   PATCH /api/sessions/:id/cancel
 * @desc    Cancel a session (terminates linked VideoRoom; no credits transferred)
 * @access  Private
 */
export const cancelSession = async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid session ID.' });
    }

    const { reason = 'Cancelled by participant' } = req.body;
    const session = await Session.findById(req.params.id);

    if (!session) {
      return res.status(404).json({
        success: false,
        message: 'Session not found.',
      });
    }

    const userId = req.user._id.toString();
    const isTeacher = session.teacher.toString() === userId;
    const isLearner = session.learner.toString() === userId;

    if (!isTeacher && !isLearner) {
      return res.status(403).json({
        success: false,
        message: 'Unauthorized. You are not a participant in this session.',
      });
    }

    if (session.status === 'Completed') {
      return res.status(400).json({
        success: false,
        message: 'Cannot cancel a session that is already completed.',
      });
    }

    if (session.status === 'Cancelled') {
      return res.status(400).json({
        success: false,
        message: 'Session is already cancelled.',
      });
    }

    session.status = 'Cancelled';
    session.cancelledAt = new Date();
    session.cancellationReason = (reason || 'Cancelled by participant').toString().trim();
    await session.save();

    // Update exchange request if exists
    if (session.exchangeRequest) {
      await ExchangeRequest.findByIdAndUpdate(session.exchangeRequest, { status: 'Cancelled' });
    }

    // Terminate any linked live VideoRoom
    try {
      await terminateSessionVideoRooms(session, req.user);
    } catch (roomErr) {
      console.warn('[VideoRoom Cancel Cleanup Warning]', roomErr.message);
    }

    // Notify other participant
    const otherUserId = isTeacher ? session.learner : session.teacher;
    try {
      const notif = await Notification.create({
        recipient: otherUserId,
        sender: req.user._id,
        type: 'session_cancelled',
        title: 'Session Cancelled ❌',
        message: `${req.user.fullName} cancelled the session for "${session.skillName}". Reason: ${session.cancellationReason}`,
        link: '/dashboard',
        metadata: { sessionId: session._id },
      });
      emitToUser(otherUserId, 'notification:new', notif);
    } catch (notifErr) {
      console.warn('[Notification Error]', notifErr.message);
    }

    emitToUser(otherUserId, 'session:updated', {
      sessionId: session._id,
      status: 'Cancelled',
    });

    return res.status(200).json({
      success: true,
      message: 'Session cancelled. No credits were transferred.',
      session,
    });
  } catch (error) {
    console.error('[Cancel Session Error]', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to cancel session.',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined,
    });
  }
};

/**
 * @route   PATCH /api/sessions/:id/rate
 * @desc    Leave rating & feedback for completed session
 * @access  Private
 */
export const rateSession = async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid session ID.' });
    }

    const { rating, feedback } = req.body;
    const numericRating = Number(rating);

    if (!Number.isFinite(numericRating) || numericRating < 1 || numericRating > 5) {
      return res.status(400).json({
        success: false,
        message: 'Rating must be a valid number between 1 and 5.',
      });
    }

    const session = await Session.findById(req.params.id);

    if (!session) {
      return res.status(404).json({
        success: false,
        message: 'Session not found.',
      });
    }

    if (session.status !== 'Completed') {
      return res.status(400).json({
        success: false,
        message: 'Can only rate completed sessions.',
      });
    }

    const userId = req.user._id.toString();
    if (session.learner.toString() !== userId) {
      return res.status(403).json({
        success: false,
        message: 'Only the learner can rate this session.',
      });
    }

    session.rating = Math.round(numericRating * 10) / 10;
    session.feedback = (feedback || '').toString().trim();
    await session.save();

    emitToUser(session.teacher, 'session:updated', {
      sessionId: session._id,
      rated: true,
      rating: session.rating,
    });

    return res.status(200).json({
      success: true,
      message: 'Thank you for your feedback!',
      session,
    });
  } catch (error) {
    console.error('[Rate Session Error]', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to submit rating.',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined,
    });
  }
};
