import CreditTransaction from '../models/CreditTransaction.js';
import User from '../models/User.js';

/**
 * @route   GET /api/wallet
 * @desc    Get user's credit wallet overview & balance summary
 * @access  Private
 */
export const getWalletOverview = async (req, res) => {
  try {
    const userId = req.user._id;

    const user = await User.findById(userId).select('skillCredits fullName email');
    if (!user) {
      return res.status(404).json({
        success: false,
        message: 'User profile not found.',
      });
    }

    // Aggregate total earned and total spent
    const earningsAgg = await CreditTransaction.aggregate([
      {
        $match: {
          user: userId,
          amount: { $gt: 0 },
        },
      },
      {
        $group: {
          _id: null,
          totalEarned: { $sum: '$amount' },
        },
      },
    ]);

    const spendingsAgg = await CreditTransaction.aggregate([
      {
        $match: {
          user: userId,
          amount: { $lt: 0 },
        },
      },
      {
        $group: {
          _id: null,
          totalSpent: { $sum: { $abs: '$amount' } },
        },
      },
    ]);

    const totalEarned = earningsAgg.length > 0 ? earningsAgg[0].totalEarned : 0;
    const totalSpent = spendingsAgg.length > 0 ? spendingsAgg[0].totalSpent : 0;

    const recentTransactions = await CreditTransaction.find({ user: userId })
      .populate('relatedUser', 'fullName email avatar collegeName')
      .populate('relatedSession', 'skillName scheduledDate status')
      .sort({ createdAt: -1 })
      .limit(10);

    const totalTransactions = await CreditTransaction.countDocuments({ user: userId });

    return res.status(200).json({
      success: true,
      wallet: {
        balance: user.skillCredits,
        totalEarned,
        totalSpent,
        totalTransactions,
        recentTransactions,
      },
    });
  } catch (error) {
    console.error('[Get Wallet Overview Error]', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to retrieve wallet details.',
      error: error.message,
    });
  }
};

/**
 * @route   GET /api/wallet/transactions
 * @desc    Get paginated credit ledger transactions
 * @access  Private
 */
export const getTransactions = async (req, res) => {
  try {
    const userId = req.user._id;
    const { page = 1, limit = 20, type } = req.query;

    const pageNum = Math.max(1, parseInt(page, 10));
    const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10)));
    const skip = (pageNum - 1) * limitNum;

    const query = { user: userId };
    if (type && type !== 'all') {
      query.type = type;
    }

    const [transactions, total] = await Promise.all([
      CreditTransaction.find(query)
        .populate('relatedUser', 'fullName email avatar collegeName')
        .populate('relatedSession', 'skillName scheduledDate status')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limitNum),
      CreditTransaction.countDocuments(query),
    ]);

    return res.status(200).json({
      success: true,
      transactions,
      pagination: {
        currentPage: pageNum,
        totalPages: Math.ceil(total / limitNum) || 1,
        totalItems: total,
        limit: limitNum,
      },
    });
  } catch (error) {
    console.error('[Get Transactions Error]', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to retrieve ledger transactions.',
      error: error.message,
    });
  }
};
