import User from '../models/User.js';
import Skill from '../models/Skill.js';
import Session from '../models/Session.js';
import ExchangeRequest from '../models/ExchangeRequest.js';
import CreditTransaction from '../models/CreditTransaction.js';

/**
 * @route   GET /api/dashboard/stats
 * @desc    Get comprehensive overview statistics for student dashboard
 * @access  Private
 */
export const getDashboardStats = async (req, res) => {
  try {
    const userId = req.user._id;

    const user = await User.findById(userId).select(
      'fullName email studentId collegeName department currentSemester skillCredits avatar bio availability learningInterests'
    );

    if (!user) {
      return res.status(404).json({
        success: false,
        message: 'Student profile not found.',
      });
    }

    const [
      teachingSkills,
      learningSkills,
      completedExchangesCount,
      activeSessionsCount,
      pendingRequestsCount,
      upcomingSessions,
      recentTransactions,
      recommendedPartners,
    ] = await Promise.all([
      // 1. Skills I Teach
      Skill.find({ user: userId, type: { $in: ['teach', 'teaching'] }, isActive: true }),

      // 2. Skills I Want to Learn
      Skill.find({ user: userId, type: { $in: ['learn', 'learning'] }, isActive: true }),

      // 3. Completed exchanges
      Session.countDocuments({
        $or: [{ teacher: userId }, { learner: userId }],
        status: 'Completed',
      }),

      // 4. Active (upcoming/rescheduled) sessions
      Session.countDocuments({
        $or: [{ teacher: userId }, { learner: userId }],
        status: { $in: ['Upcoming', 'Rescheduled'] },
      }),

      // 5. Pending incoming & outgoing requests
      ExchangeRequest.countDocuments({
        $or: [{ recipient: userId }, { requester: userId }],
        status: 'Pending',
      }),

      // 6. Upcoming sessions
      Session.find({
        $or: [{ teacher: userId }, { learner: userId }],
        status: { $in: ['Upcoming', 'Rescheduled'] },
      })
        .populate('teacher', 'fullName email avatar collegeName department')
        .populate('learner', 'fullName email avatar collegeName department')
        .sort({ scheduledDate: 1 })
        .limit(5),

      // 7. Recent transactions
      CreditTransaction.find({ user: userId })
        .populate('relatedUser', 'fullName email')
        .sort({ createdAt: -1 })
        .limit(5),

      // 8. Recommended learning partners (students offering skills user might want, excluding self)
      Skill.find({
        user: { $ne: userId },
        type: { $in: ['teach', 'teaching'] },
        isActive: true,
      })
        .populate('user', 'fullName collegeName department avatar')
        .limit(6),
    ]);

    // Format recommended partner cards
    const partnerMap = new Map();
    for (const s of recommendedPartners) {
      if (s.user && !partnerMap.has(s.user._id.toString())) {
        partnerMap.set(s.user._id.toString(), {
          studentId: s.user._id,
          fullName: s.user.fullName,
          collegeName: s.user.collegeName,
          department: s.user.department,
          avatar: s.user.avatar,
          topSkill: s.name,
          category: s.category,
          proficiency: s.proficiency,
        });
      }
    }

    return res.status(200).json({
      success: true,
      stats: {
        user,
        creditBalance: user.skillCredits,
        teachingCount: teachingSkills.length,
        teachingSkills,
        learningCount: learningSkills.length,
        learningSkills,
        completedExchanges: completedExchangesCount,
        activeSessions: activeSessionsCount,
        pendingRequests: pendingRequestsCount,
        upcomingSessions,
        recentTransactions,
        recommendedPartners: Array.from(partnerMap.values()),
      },
    });
  } catch (error) {
    console.error('[Get Dashboard Stats Error]', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to retrieve dashboard statistics.',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined,
    });
  }
};

/**
 * @route   GET /api/dashboard/teacher
 * @desc    Get role-specific dashboard statistics for Teacher mode
 * @access  Private (Teacher mode required)
 */
export const getTeacherDashboard = async (req, res) => {
  try {
    const userId = req.user._id;
    const user = await User.findById(userId);

    if (!user) {
      return res.status(404).json({ success: false, message: 'Student profile not found.' });
    }

    // Backend active mode validation
    if (!user.activeMode) {
      return res.status(403).json({
        success: false,
        requireRoleSelection: true,
        message: 'No active role selected. Please select Teacher or Learner role first.',
      });
    }

    if (user.activeMode !== 'teacher') {
      return res.status(403).json({
        success: false,
        message: "Access forbidden. Your active mode is currently set to 'learner'. Switch to teacher mode to view this dashboard.",
        activeMode: user.activeMode,
      });
    }

    const [
      skillsOffered,
      pendingRequests,
      upcomingTeachingSessions,
      completedSessions,
      earningTransactions,
      ratedSessions,
    ] = await Promise.all([
      // 1. Total skills offered
      Skill.find({ user: userId, type: { $in: ['teach', 'teaching'] }, isActive: true }).sort({ createdAt: -1 }),

      // 2. Pending incoming requests for this teacher
      ExchangeRequest.find({ recipient: userId, status: 'Pending' })
        .populate('requester', 'fullName collegeName department currentSemester avatar email skillCredits')
        .populate('skill', 'name category proficiency creditsPerHour')
        .sort({ createdAt: -1 }),

      // 3. Upcoming teaching sessions
      Session.find({
        teacher: userId,
        status: { $in: ['Upcoming', 'Rescheduled'] },
      })
        .populate('learner', 'fullName collegeName department currentSemester avatar email')
        .sort({ scheduledDate: 1, scheduledTime: 1 }),

      // 4. Completed teaching sessions
      Session.find({
        teacher: userId,
        status: 'Completed',
      })
        .populate('learner', 'fullName collegeName department currentSemester avatar email')
        .sort({ completedAt: -1, scheduledDate: -1 }),

      // 5. Credits earned transactions
      CreditTransaction.find({
        user: userId,
        type: { $in: ['session_earning', 'credit'] },
      }).sort({ createdAt: -1 }),

      // 6. Rated sessions for reviews and reputation
      Session.find({
        teacher: userId,
        status: 'Completed',
        rating: { $exists: true, $ne: null },
      })
        .populate('learner', 'fullName collegeName department avatar')
        .sort({ completedAt: -1 }),
    ]);

    // Calculate credits earned, unique students mentored, and hours taught
    const totalCreditsEarnedFromSessions = completedSessions.reduce(
      (sum, s) => sum + (s.creditsAmount || 0),
      0
    );
    const totalCreditsEarnedFromTx = earningTransactions
      .filter((tx) => tx.type === 'session_earning')
      .reduce((sum, tx) => sum + (tx.amount || 0), 0);
    const creditsEarned = Math.max(totalCreditsEarnedFromSessions, totalCreditsEarnedFromTx);

    const studentsHelped = new Set(
      completedSessions.map((s) => s.learner?._id?.toString()).filter(Boolean)
    ).size;
    const teachingHours = completedSessions.reduce((sum, s) => sum + (s.durationHours || 1), 0);

    // Reviews and reputation calculation
    const totalReviews = ratedSessions.length;
    const averageRating =
      totalReviews > 0
        ? Number(
            (
              ratedSessions.reduce((sum, s) => sum + (s.rating || 0), 0) / totalReviews
            ).toFixed(1)
          )
        : 0;

    // Recent teaching activities
    const recentActivities = [
      ...pendingRequests.slice(0, 3).map((r) => ({
        type: 'request_received',
        title: `Incoming Exchange Request from ${r.requester?.fullName || 'Student'}`,
        description: `Wants to learn "${r.skillName}" (${r.durationHours || 1} hr)`,
        timestamp: r.createdAt,
        status: r.status,
        id: r._id,
      })),
      ...upcomingTeachingSessions.slice(0, 3).map((s) => ({
        type: 'session_scheduled',
        title: `Upcoming Session with ${s.learner?.fullName || 'Student'}`,
        description: `Subject: "${s.skillName}" on ${new Date(s.scheduledDate).toLocaleDateString()} at ${s.scheduledTime}`,
        timestamp: s.createdAt || s.scheduledDate,
        status: s.status,
        id: s._id,
      })),
      ...completedSessions.slice(0, 3).map((s) => ({
        type: 'session_completed',
        title: `Completed Teaching Session: ${s.skillName}`,
        description: `Earned +${s.creditsAmount} Skill Credits from ${s.learner?.fullName || 'Learner'}`,
        timestamp: s.completedAt || s.updatedAt,
        status: s.status,
        id: s._id,
      })),
    ]
      .sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp))
      .slice(0, 6);

    return res.status(200).json({
      success: true,
      mode: 'teacher',
      stats: {
        totalSkillsOffered: skillsOffered.length,
        skillsOffered,
        pendingRequestsCount: pendingRequests.length,
        pendingRequests,
        upcomingSessionsCount: upcomingTeachingSessions.length,
        upcomingTeachingSessions,
        completedSessionsCount: completedSessions.length,
        completedSessions,
        studentsHelped,
        teachingHours,
        creditsEarned,
        creditBalance: user.skillCredits,
        recentActivities,
        reviews: ratedSessions.map((s) => ({
          sessionId: s._id,
          learnerName: s.learner?.fullName || 'Student',
          learnerAvatar: s.learner?.avatar,
          learnerCollege: s.learner?.collegeName,
          skillName: s.skillName,
          rating: s.rating,
          feedback: s.feedback || 'Great learning session!',
          date: s.completedAt || s.scheduledDate,
        })),
        averageRating,
        totalReviews,
      },
    });
  } catch (error) {
    console.error('[Get Teacher Dashboard Error]', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to retrieve teacher dashboard data.',
      error: error.message,
    });
  }
};

/**
 * @route   GET /api/dashboard/learner
 * @desc    Get role-specific dashboard statistics for Learner mode
 * @access  Private (Learner mode required)
 */
export const getLearnerDashboard = async (req, res) => {
  try {
    const userId = req.user._id;
    const user = await User.findById(userId);

    if (!user) {
      return res.status(404).json({ success: false, message: 'Student profile not found.' });
    }

    // Backend active mode validation
    if (!user.activeMode) {
      return res.status(403).json({
        success: false,
        requireRoleSelection: true,
        message: 'No active role selected. Please select Teacher or Learner role first.',
      });
    }

    if (user.activeMode !== 'learner') {
      return res.status(403).json({
        success: false,
        message: "Access forbidden. Your active mode is currently set to 'teacher'. Switch to learner mode to view this dashboard.",
        activeMode: user.activeMode,
      });
    }

    const [
      pendingOutgoingRequests,
      upcomingLearningSessions,
      completedSessions,
      learningSkillsWanted,
      recommendedTeachersSkills,
    ] = await Promise.all([
      // 1. Pending learning requests sent by this learner
      ExchangeRequest.find({ requester: userId, status: 'Pending' })
        .populate('recipient', 'fullName collegeName department currentSemester avatar email')
        .populate('skill', 'name category proficiency creditsPerHour')
        .sort({ createdAt: -1 }),

      // 2. Upcoming learning sessions
      Session.find({
        learner: userId,
        status: { $in: ['Upcoming', 'Rescheduled'] },
      })
        .populate('teacher', 'fullName collegeName department currentSemester avatar email')
        .sort({ scheduledDate: 1, scheduledTime: 1 }),

      // 3. Completed learning sessions
      Session.find({
        learner: userId,
        status: 'Completed',
      })
        .populate('teacher', 'fullName collegeName department currentSemester avatar email')
        .sort({ completedAt: -1, scheduledDate: -1 }),

      // 4. Skills user wants to learn (from Skill collection or User model)
      Skill.find({ user: userId, type: { $in: ['learn', 'learning'] }, isActive: true }),

      // 5. Recommended teachers (active teaching skills by other students)
      Skill.find({
        user: { $ne: userId },
        type: { $in: ['teach', 'teaching'] },
        isActive: true,
      })
        .populate('user', 'fullName collegeName department currentSemester avatar skillCredits')
        .limit(10),
    ]);

    // Unique skills currently being learned
    const skillsLearningSet = new Set();
    const skillsLearningList = [];

    // From upcoming sessions
    for (const s of upcomingLearningSessions) {
      if (s.skillName && !skillsLearningSet.has(s.skillName.toLowerCase())) {
        skillsLearningSet.add(s.skillName.toLowerCase());
        skillsLearningList.push({
          name: s.skillName,
          status: 'In Progress',
          teacherName: s.teacher?.fullName || 'Peer Mentor',
          nextSession: `${new Date(s.scheduledDate).toLocaleDateString()} at ${s.scheduledTime}`,
        });
      }
    }

    // From completed sessions
    for (const s of completedSessions) {
      if (s.skillName && !skillsLearningSet.has(s.skillName.toLowerCase())) {
        skillsLearningSet.add(s.skillName.toLowerCase());
        skillsLearningList.push({
          name: s.skillName,
          status: 'Mastered',
          teacherName: s.teacher?.fullName || 'Peer Mentor',
          completedAt: s.completedAt,
        });
      }
    }

    // From user's declared wanted skills
    const declaredWanted = Array.isArray(user.skillsWanted) ? user.skillsWanted : [];
    for (const sName of declaredWanted) {
      if (sName && !skillsLearningSet.has(sName.toLowerCase())) {
        skillsLearningSet.add(sName.toLowerCase());
        skillsLearningList.push({
          name: sName,
          status: 'Goal',
          teacherName: 'Looking for teacher',
        });
      }
    }

    for (const s of learningSkillsWanted) {
      if (s.name && !skillsLearningSet.has(s.name.toLowerCase())) {
        skillsLearningSet.add(s.name.toLowerCase());
        skillsLearningList.push({
          name: s.name,
          status: 'Goal',
          category: s.category,
          proficiency: s.proficiency,
        });
      }
    }

    // Recommended teachers formatting
    const teacherMap = new Map();
    for (const s of recommendedTeachersSkills) {
      if (s.user && !teacherMap.has(s.user._id.toString())) {
        teacherMap.set(s.user._id.toString(), {
          teacherId: s.user._id,
          fullName: s.user.fullName,
          collegeName: s.user.collegeName,
          department: s.user.department,
          avatar: s.user.avatar,
          skillName: s.name,
          skillId: s._id,
          category: s.category,
          proficiency: s.proficiency,
          creditsPerHour: s.creditsPerHour || 10,
          expectedDuration: s.expectedDuration || '1 hour',
        });
      }
    }

    // Learning progress metrics
    const totalHoursLearned = completedSessions.reduce((sum, s) => sum + (s.durationHours || 1), 0);
    const creditsInvested = completedSessions.reduce((sum, s) => sum + (s.creditsAmount || 0), 0);
    const goalCount = Math.max(skillsLearningList.length, 3);
    const completedCount = completedSessions.length;
    const progressPercentage = Math.min(Math.round((completedCount / goalCount) * 100), 100);

    return res.status(200).json({
      success: true,
      mode: 'learner',
      stats: {
        availableCredits: user.skillCredits,
        skillsLearning: skillsLearningList,
        skillsLearningCount: skillsLearningList.length,
        pendingRequestsCount: pendingOutgoingRequests.length,
        pendingRequests: pendingOutgoingRequests,
        upcomingSessionsCount: upcomingLearningSessions.length,
        upcomingLearningSessions,
        completedSessionsCount: completedSessions.length,
        completedSessions,
        learningProgress: {
          totalHoursLearned,
          creditsInvested,
          completedCount,
          goalCount,
          progressPercentage,
        },
        learningGoals: skillsLearningList,
        recommendedTeachers: Array.from(teacherMap.values()),
      },
    });
  } catch (error) {
    console.error('[Get Learner Dashboard Error]', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to retrieve learner dashboard data.',
      error: error.message,
    });
  }
};
