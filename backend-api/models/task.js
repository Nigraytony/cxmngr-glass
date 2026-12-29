const mongoose = require('mongoose');

const taskStatuses = ['Not Started', 'Pending', 'In Progress', 'Completed', 'Deleted'];

// Task schema aligned with the requested JSON shape.
const taskSchema = new mongoose.Schema({
    taskId: { type: String }, // human-friendly id like T-100
    wbs: { type: String, default: null },
    projectId: { type: mongoose.Schema.Types.ObjectId, ref: 'Project' },
    name: { type: String, required: true },
    description: { type: String, default: '' },
    notes: { type: String, default: '' },
    start: { type: Date },
    end: { type: Date },
    duration: { type: Number },
    percentComplete: { type: Number, min: 0, max: 100, default: 0 },
    status: { type: String, enum: taskStatuses, default: 'Not Started' },
    cost: { type: Number, default: 0 },
    autoCost: { type: Boolean, default: true },
    expenses: {
        airfare: { type: Number, default: 0 },
        hotel: { type: Number, default: 0 },
        rentalCar: { type: Number, default: 0 },
        food: { type: Number, default: 0 },
        mileage: { type: Number, default: 0 },
        labor: { type: Number, default: 0 },
        other1: { type: Number, default: 0 },
        other2: { type: Number, default: 0 },
    },
    parentId: { type: String, default: null },
    dependencies: { type: [String], default: [] },
    assignee: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    tags: { type: [String], default: [] },
    activityId: { type: String, default: null },
    deleted: { type: Boolean, default: false },
    // What happened to it (utils/recordLog.js); left out unless asked for
    logs: { type: [mongoose.Schema.Types.Mixed], default: undefined, select: false },
}, { timestamps: true });

// Ensure sensible defaults for dates on save. A task known to have no date yet
// (`$locals.undated`) stays without one.
taskSchema.pre('save', function (next) {
    try {
        if (!this.start && this.createdAt && !this.$locals.undated) this.start = this.createdAt;
        if (!this.end && this.start) this.end = this.start;
    } catch (e) { /* ignore */ }
    next();
});

taskSchema.index({ projectId: 1 });
taskSchema.index({ taskId: 1 });

const Task = mongoose.model('Task', taskSchema);

module.exports = Task;
module.exports.taskStatuses = taskStatuses;
