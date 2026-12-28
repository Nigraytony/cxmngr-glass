/**
 * How many checklist questions of a project's records (`Model`: Equipment or
 * System) are answered. A question counts once it has an answer (yes, no or
 * n/a) or is marked done.
 */
async function checklistProgress(Model, projectId) {
  const [totals = {}] = await Model.aggregate([
    { $match: { projectId } },
    { $project: { checklists: 1 } },
    { $unwind: { path: '$checklists', preserveNullAndEmptyArrays: true } },
    { $project: { question: '$checklists.questions' } },
    { $unwind: { path: '$question', preserveNullAndEmptyArrays: true } },
    {
      $group: {
        _id: null,
        totalQuestions: { $sum: { $cond: [{ $gt: ['$question', null] }, 1, 0] } },
        answeredQuestions: {
          $sum: {
            $cond: [
              {
                $and: [
                  { $gt: ['$question', null] },
                  {
                    $or: [
                      { $eq: ['$question.done', true] },
                      { $eq: ['$question.is_complete', true] },
                      {
                        $and: [
                          { $ne: ['$question.answer', null] },
                          {
                            $ne: [
                              { $convert: { input: '$question.answer', to: 'string', onError: '', onNull: '' } },
                              '',
                            ],
                          },
                        ],
                      },
                    ],
                  },
                ],
              },
              1,
              0,
            ],
          },
        },
      },
    },
  ])
  const totalQuestions = Number(totals.totalQuestions || 0)
  const answeredQuestions = Number(totals.answeredQuestions || 0)
  return { answeredQuestions, totalQuestions, pct: totalQuestions ? Math.round((answeredQuestions / totalQuestions) * 100) : 0 }
}

module.exports = { checklistProgress }
