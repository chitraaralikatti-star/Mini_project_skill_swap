import mongoose from 'mongoose';
import Skill, { SKILL_CATEGORIES, PROFICIENCY_LEVELS } from '../models/Skill.js';
import User from '../models/User.js';

const escapeRegex = (str) => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * @route   GET /api/skills
 * @desc    Get all public skills with search, category, and proficiency filters
 * @access  Public
 */
export const getSkills = async (req, res) => {
  try {
    const {
      search,
      category,
      proficiency,
      type = 'teaching',
      page = 1,
      limit = 12,
      excludeUser,
    } = req.query;

    const query = { isActive: true };

    if (type && type !== 'all') {
      if (type === 'teach' || type === 'teaching') {
        query.type = { $in: ['teaching', 'teach'] };
      } else if (type === 'learn' || type === 'learning') {
        query.type = { $in: ['learning', 'learn'] };
      } else {
        query.type = type;
      }
    }

    if (category && category !== 'All') {
      query.category = category;
    }

    if (proficiency && proficiency !== 'All') {
      query.proficiency = proficiency;
    }

    if (excludeUser) {
      query.user = { $ne: excludeUser };
    }

    if (search && search.trim() !== '') {
      const searchRegex = new RegExp(escapeRegex(search.trim()), 'i');
      query.$or = [
        { name: searchRegex },
        { description: searchRegex },
        { tags: searchRegex },
        { category: searchRegex },
      ];
    }

    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(50, Math.max(1, parseInt(limit, 10) || 12));
    const skip = (pageNum - 1) * limitNum;

    const total = await Skill.countDocuments(query);
    const skills = await Skill.find(query)
      .populate('user', 'fullName collegeName department currentSemester avatar bio skillCredits')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limitNum);

    return res.status(200).json({
      success: true,
      skills,
      pagination: {
        total,
        page: pageNum,
        pages: Math.ceil(total / limitNum) || 1,
        limit: limitNum,
      },
      categories: SKILL_CATEGORIES,
      proficiencyLevels: PROFICIENCY_LEVELS,
    });
  } catch (error) {
    console.error('[Get Skills Error]', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to retrieve skills.',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined,
    });
  }
};

/**
 * @route   GET /api/skills/my
 * @desc    Get skills created by the authenticated student
 * @access  Private
 */
export const getMySkills = async (req, res) => {
  try {
    const skills = await Skill.find({ user: req.user._id }).sort({ createdAt: -1 });
    return res.status(200).json({
      success: true,
      skills,
    });
  } catch (error) {
    console.error('[Get My Skills Error]', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to retrieve your skills.',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined,
    });
  }
};

/**
 * @route   GET /api/skills/:id
 * @desc    Get skill details by ID
 * @access  Public
 */
export const getSkillById = async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid skill ID.' });
    }

    const skill = await Skill.findById(req.params.id).populate(
      'user',
      'fullName collegeName department currentSemester avatar bio skillCredits'
    );

    if (!skill) {
      return res.status(404).json({
        success: false,
        message: 'Skill not found.',
      });
    }

    return res.status(200).json({
      success: true,
      skill,
    });
  } catch (error) {
    console.error('[Get Skill By ID Error]', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to retrieve skill details.',
      error: error.message,
    });
  }
};

/**
 * @route   POST /api/skills
 * @desc    Create a new skill (teaching or learning)
 * @access  Private
 */
export const createSkill = async (req, res) => {
  try {
    const {
      name,
      type = 'teaching',
      category,
      proficiency = 'Intermediate',
      description,
      availability = 'Flexible',
      expectedDuration = '1 hour',
      creditsPerHour = 10,
      tags = [],
    } = req.body;

    if (!name || name.trim().length < 2) {
      return res.status(400).json({
        success: false,
        message: 'Skill name is required (minimum 2 characters).',
      });
    }

    if (!category || !SKILL_CATEGORIES.includes(category)) {
      return res.status(400).json({
        success: false,
        message: `Please select a valid category from: ${SKILL_CATEGORIES.join(', ')}`,
      });
    }

    if (!description || description.trim().length < 10) {
      return res.status(400).json({
        success: false,
        message: 'Please provide a descriptive explanation (minimum 10 characters).',
      });
    }

    const cleanTags = Array.isArray(tags)
      ? tags.map((t) => t.trim()).filter(Boolean)
      : typeof tags === 'string'
      ? tags.split(',').map((t) => t.trim()).filter(Boolean)
      : [];

    const skill = new Skill({
      user: req.user._id,
      name: name.trim(),
      type: type === 'learning' ? 'learning' : 'teaching',
      category,
      proficiency,
      description: description.trim(),
      availability: availability.trim(),
      expectedDuration: expectedDuration.trim(),
      creditsPerHour: Math.max(5, Math.min(50, parseInt(creditsPerHour, 10) || 10)),
      tags: cleanTags,
    });

    await skill.save();

    // Sync with User profile array
    const updateField = skill.type === 'teaching' ? 'skillsOffered' : 'skillsWanted';
    await User.findByIdAndUpdate(req.user._id, {
      $addToSet: { [updateField]: skill.name },
    });

    return res.status(201).json({
      success: true,
      message: `Skill "${skill.name}" successfully listed!`,
      skill,
    });
  } catch (error) {
    console.error('[Create Skill Error]', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to create skill.',
      error: error.message,
    });
  }
};

/**
 * @route   PUT /api/skills/:id
 * @desc    Update an existing skill
 * @access  Private (Owner only)
 */
export const updateSkill = async (req, res) => {
  try {
    const skill = await Skill.findById(req.params.id);

    if (!skill) {
      return res.status(404).json({
        success: false,
        message: 'Skill not found.',
      });
    }

    if (skill.user.toString() !== req.user._id.toString()) {
      return res.status(403).json({
        success: false,
        message: 'Unauthorized. You can only edit your own skills.',
      });
    }

    const {
      name,
      category,
      proficiency,
      description,
      availability,
      expectedDuration,
      creditsPerHour,
      tags,
    } = req.body;

    if (name) skill.name = name.trim();
    if (category && SKILL_CATEGORIES.includes(category)) skill.category = category;
    if (proficiency && PROFICIENCY_LEVELS.includes(proficiency)) skill.proficiency = proficiency;
    if (description) skill.description = description.trim();
    if (availability) skill.availability = availability.trim();
    if (expectedDuration) skill.expectedDuration = expectedDuration.trim();
    if (creditsPerHour) {
      skill.creditsPerHour = Math.max(5, Math.min(50, parseInt(creditsPerHour, 10) || 10));
    }
    if (tags !== undefined) {
      skill.tags = Array.isArray(tags)
        ? tags.map((t) => t.trim()).filter(Boolean)
        : typeof tags === 'string'
        ? tags.split(',').map((t) => t.trim()).filter(Boolean)
        : [];
    }

    await skill.save();

    return res.status(200).json({
      success: true,
      message: 'Skill updated successfully.',
      skill,
    });
  } catch (error) {
    console.error('[Update Skill Error]', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to update skill.',
      error: error.message,
    });
  }
};

/**
 * @route   DELETE /api/skills/:id
 * @desc    Delete a skill
 * @access  Private (Owner only)
 */
export const deleteSkill = async (req, res) => {
  try {
    const skill = await Skill.findById(req.params.id);

    if (!skill) {
      return res.status(404).json({
        success: false,
        message: 'Skill not found.',
      });
    }

    if (skill.user.toString() !== req.user._id.toString()) {
      return res.status(403).json({
        success: false,
        message: 'Unauthorized. You can only delete your own skills.',
      });
    }

    const skillName = skill.name;
    const skillType = skill.type;

    await Skill.findByIdAndDelete(req.params.id);

    // Remove from user profile array
    const updateField = skillType === 'teaching' ? 'skillsOffered' : 'skillsWanted';
    await User.findByIdAndUpdate(req.user._id, {
      $pull: { [updateField]: skillName },
    });

    return res.status(200).json({
      success: true,
      message: `Skill "${skillName}" removed successfully.`,
    });
  } catch (error) {
    console.error('[Delete Skill Error]', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to delete skill.',
      error: error.message,
    });
  }
};
